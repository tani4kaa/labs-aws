import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s) => createHash('sha256').update(s).digest();

// Проста відповідь (enableSimpleResponses): лише { isAuthorized }.
export const handler = async (event) => {
  const expected = process.env.API_TOKEN ?? '';
  const header = event.headers?.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const ok = expected !== '' && token !== '' && timingSafeEqual(digest(token), digest(expected));
  return { isAuthorized: ok };
};
