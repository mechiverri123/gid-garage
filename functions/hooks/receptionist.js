// POST /hooks/receptionist — the AI phone receptionist (phone-agent/agent.py).
// Outside the Access "jarvis*" match like the other hooks; its own secret
// (X-GID-Receptionist = RECEPTIONIST_SECRET) is its auth. Logic: _lib/receptionist.js.
export { handleReceptionist as onRequestPost } from '../_lib/receptionist.js';
