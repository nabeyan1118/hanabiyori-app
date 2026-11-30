export async function handler(event, { client, requireUserId, fetch, lineChannelIds, now, authAdmin }) {
  const json = (statusCode, value, extraHeaders = {}) => ({ statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders }, body: JSON.stringify(value) });
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' }, { Allow: 'POST' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }
  if (!body || !['status', 'link', 'enter'].includes(body.action) || typeof body.idToken !== 'string' || !body.idToken.trim()) return json(400, { error: 'Invalid input' });
  try {
    const userId = body.action === 'link' ? await requireUserId(client, event) : null;
    if (!Array.isArray(lineChannelIds) || !lineChannelIds.length) throw new Error('Configuration unavailable');
    let verified = null;
    for (const lineChannelId of lineChannelIds) {
      try {
        const response = await fetch('https://api.line.me/oauth2/v2.1/verify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: body.idToken, client_id: lineChannelId }) });
        if (!response.ok) continue;
        const candidate = await response.json();
        if (typeof candidate?.sub !== 'string' || !candidate.sub || typeof candidate.exp !== 'number' || candidate.exp <= now() / 1000) continue;
        verified = candidate;
        break;
      } catch { /* Try the next channel. */ }
    }
    if (!verified) return json(401, { error: 'Invalid token' });
    const ip = Object.entries(event.headers || {}).find(([name]) => name.toLowerCase() === 'x-nf-client-connection-ip')?.[1] || 'unknown';
    const since = new Date(now() - 3600000).toISOString();
    const { error: logError } = await client.from('line_auth_log').insert({ line_user_id: verified.sub, ip });
    if (logError) throw logError;
    for (const [column, value] of [['line_user_id', verified.sub], ['ip', ip]]) {
      const { count, error } = await client.from('line_auth_log').select('*', { count: 'exact', head: true }).eq(column, value).gte('at', since);
      if (error) throw error;
      if (count > 10) return json(429, { error: 'Please try again later' });
    }
    const { data: linked, error: lookupError } = await client.from('members').select('id').eq('line_user_id', verified.sub).maybeSingle();
    if (lookupError) throw lookupError;
    if (body.action === 'status') return json(200, linked ? { linked: true, memberId: linked.id } : { linked: false });
    if (body.action === 'enter') {
      const email = `${verified.sub}@line.hanafuda-biyori.local`;
      if (linked) {
        const linkedEmail = await authAdmin.getUserEmailById(linked.id);
        if (linkedEmail == null) throw new Error('User email unavailable');
        return json(200, { entered: true, created: false, tokenHash: await authAdmin.issueTokenHash(linkedEmail) });
      }
      let userId = await authAdmin.findUserIdByEmail(email);
      if (!userId) userId = (await authAdmin.createUser(email)).id;
      const findByLine = async () => {
        const { data, error } = await client.from('members').select('id').eq('line_user_id', verified.sub).maybeSingle();
        if (error) throw error;
        return data;
      };
      const findById = async () => {
        const { data, error } = await client.from('members').select('id, line_user_id').eq('id', userId).maybeSingle();
        if (error) throw error;
        return data;
      };
      const attach = async (member) => {
        if (member.line_user_id === verified.sub) return member;
        if (member.line_user_id !== null) throw new Error('Member LINE ID mismatch');
        const { data, error } = await client.from('members').update({ line_user_id: verified.sub }).eq('id', userId).is('line_user_id', null).select('id').maybeSingle();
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
        const { error: insertError } = await client.from('members').insert({ id: userId, line_user_id: verified.sub });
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
      if (!created) {
        const currentEmail = await authAdmin.getUserEmailById(current.id);
        if (currentEmail == null) throw new Error('User email unavailable');
        return json(200, { entered: true, created: false, tokenHash: await authAdmin.issueTokenHash(currentEmail) });
      }
      return json(200, { entered: true, created: true, tokenHash: await authAdmin.issueTokenHash(email) });
    }
    if (linked && linked.id !== userId) return json(409, { error: 'Already linked' });
    const { data: member, error: memberError } = await client.from('members').select('line_user_id').eq('id', userId).maybeSingle();
    if (memberError) throw memberError;
    if (!member) throw new Error('Member unavailable');
    if (member.line_user_id === verified.sub) return json(200, { linked: true });
    if (member.line_user_id !== null) return json(409, { error: 'Already linked' });
    const { data: updated, error: updateError } = await client.from('members').update({ line_user_id: verified.sub }).eq('id', userId).is('line_user_id', null).select('id').maybeSingle();
    if (updateError?.code === '23505') return json(409, { error: 'Already linked' });
    if (updateError) throw updateError;
    if (!updated) {
      const { data: current, error } = await client.from('members').select('line_user_id').eq('id', userId).maybeSingle();
      if (error) throw error;
      return current?.line_user_id === verified.sub ? json(200, { linked: true }) : json(409, { error: 'Already linked' });
    }
    return json(200, { linked: true });
  } catch (error) {
    if (error.statusCode === 401) return json(401, { error: 'Unauthorized' });
    return json(500, { error: 'Please try again later' });
  }
}
