// node route-calls.cjs [cell]   Points the Twilio number at /hooks/phone (Josh first, then the owner's cell).
// node route-calls.cjs trunk    Puts it back on the plain SIP trunk.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const e = {};
for (const l of fs.readFileSync(path.join(__dirname, '.env.secrets'), 'utf8').split(/\r?\n/)) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) e[m[1]] = m[2].trim(); }
const headers = { Authorization: 'Basic ' + Buffer.from(`${e.TWILIO_ACCOUNT_SID}:${e.TWILIO_AUTH_TOKEN}`).toString('base64') };
const api = async (url, data) => { const r = await fetch(url, { headers, ...(data ? { method: 'POST', body: new URLSearchParams(data) } : {}) }); const j = await r.json(); if (!r.ok) throw new Error(j.message); return j; };
(async () => {
  const base = `https://api.twilio.com/2010-04-01/Accounts/${e.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers`;
  const n = (await api(`${base}.json?PhoneNumber=${encodeURIComponent(e.TWILIO_NUMBER)}`)).incoming_phone_numbers[0];
  if (process.argv[2] === 'trunk') {
    const t = (await api('https://trunking.twilio.com/v1/Trunks')).trunks.find(x => x.friendly_name === 'GID receptionist');
    await api(`${base}/${n.sid}.json`, { TrunkSid: t.sid });
    return console.log('back on the SIP trunk');
  }
  const cell = '+' + (process.argv[2] || e.OWNER_TRANSFER_NUMBER).replace(/\D/g, '');
  const sig = crypto.createHmac('sha256', e.RECEPTIONIST_SECRET).update(`phone:${cell}`).digest('hex');
  const twiml = `<Response><Dial answerOnBridge="true" timeout="12"><Sip>sip:${e.TWILIO_NUMBER}@4vtnrvvkiqi.sip.livekit.cloud;transport=tcp</Sip></Dial><Dial answerOnBridge="true" timeout="25">${cell}</Dial></Response>`;
  const r = await api(`${base}/${n.sid}.json`, {
    TrunkSid: '', VoiceUrl: `https://gidgarage.com/hooks/phone?cell=${encodeURIComponent(cell)}&sig=${sig}`, VoiceMethod: 'POST',
    VoiceFallbackUrl: `https://twimlets.com/echo?Twiml=${encodeURIComponent(twiml)}`, VoiceFallbackMethod: 'GET',
  });
  console.log('calls go to Josh first, then', cell.slice(0, 5) + '...' + cell.slice(-2), '| on trunk:', !!r.trunk_sid);
})().catch(err => { console.error(err.message); process.exit(1); });
