export async function handler(event, { client, authAdmin, channelSecret, verifySignature }) {
  const json = (statusCode, value, extraHeaders = {}) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders },
    body: JSON.stringify(value),
  });
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' }, { Allow: 'POST' });

  const signature = Object.entries(event.headers || {}).find(([name]) => name.toLowerCase() === 'x-line-signature')?.[1];
  let valid = false;
  if (channelSecret && typeof signature === 'string' && signature && typeof event.rawBody === 'string') {
    try { valid = await verifySignature(event.rawBody, signature, channelSecret); } catch { /* Invalid signature. */ }
  }
  if (!valid) return json(401, { error: 'Unauthorized' });

  let body;
  try { body = JSON.parse(event.rawBody); } catch { return json(400, { error: 'Invalid JSON' }); }
  const events = Array.isArray(body?.events) ? body.events : [];
  try {
    for (const item of events) {
      const lineUserId = item?.source?.userId;
      if (item?.type !== 'follow' || typeof lineUserId !== 'string' || !lineUserId.trim()) continue;
      const { data: linked, error: lookupError } = await client.from('members').select('id').eq('line_user_id', lineUserId).maybeSingle();
      if (lookupError) throw lookupError;
      if (linked) continue;
      const email = `${lineUserId}@line.hanafuda-biyori.local`;
      let userId = await authAdmin.findUserIdByEmail(email);
      if (!userId) userId = (await authAdmin.createUser(email)).id;
      const findByLine = async () => {
        const { data, error } = await client.from('members').select('id').eq('line_user_id', lineUserId).maybeSingle();
        if (error) throw error;
        return data;
      };
      const findById = async () => {
        const { data, error } = await client.from('members').select('id, line_user_id').eq('id', userId).maybeSingle();
        if (error) throw error;
        return data;
      };
      const attach = async (member) => {
        if (member.line_user_id === lineUserId) return member;
        if (member.line_user_id !== null) throw new Error('Member LINE ID mismatch');
        const { data, error } = await client.from('members').update({ line_user_id: lineUserId }).eq('id', userId).is('line_user_id', null).select('id').maybeSingle();
        if (error) throw error;
        if (data) return data;
        const current = await findByLine();
        if (!current) throw new Error('Member LINE ID update conflict');
        return current;
      };
      let current = await findById();
      let created = false;
      if (current) {
        current = await attach(current);
      } else {
        const { error: insertError } = await client.from('members').insert({ id: userId, line_user_id: lineUserId });
        if (insertError?.code === '23505') {
          current = await findByLine();
          if (!current) {
            current = await findById();
            if (!current) throw insertError;
            current = await attach(current);
          }
        } else if (insertError) throw insertError;
        else created = true;
      }
    }
    return json(200, { ok: true });
  } catch (error) {
    console.error('LINE webhook event processing failed', error);
    return json(500, { error: 'Please try again later' });
  }
}
