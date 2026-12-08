export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const httpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

/** Розбір тіла запиту: некоректний JSON -> 400, JSON не-об'єкт -> 422, порожнє тіло -> {}. */
export function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw httpError(400, 'body is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw httpError(422, 'body must be a JSON object');
  }
  return parsed;
}

/**
 * Значення query-параметра. Береться з rawQueryString і декодується через
 * decodeURIComponent: '+' лишається плюсом (важливо для email виду a+b@x.com).
 */
export function queryParam(event, name) {
  const raw = event.rawQueryString;
  if (typeof raw === 'string' && raw.length > 0) {
    for (const pair of raw.split('&')) {
      const idx = pair.indexOf('=');
      const key = idx === -1 ? pair : pair.slice(0, idx);
      const val = idx === -1 ? '' : pair.slice(idx + 1);
      if (safeDecode(key) === name) return safeDecode(val);
    }
    return undefined;
  }
  return event.queryStringParameters?.[name];
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Обгортка хендлера: помилки зі statusCode -> відповідь, решта -> 500 без витоку деталей. */
export const handle = (fn) => async (event) => {
  try {
    return await fn(event);
  } catch (err) {
    if (err.statusCode && err.statusCode < 500) {
      return json(err.statusCode, { error: err.message });
    }
    console.error(JSON.stringify({ level: 'error', name: err.name, message: err.message }));
    return json(500, { error: 'internal error' });
  }
};

/** Структурований JSON-лог: рядок у CloudWatch легко фільтрувати та читати. */
export const log = (level, message, fields = {}) =>
  console.log(JSON.stringify({ level, message, ...fields }));
