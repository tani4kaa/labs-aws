const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

export function validateOrg(input = {}) {
  const errors = [];
  if (typeof input.orgId !== 'string' || !ID.test(input.orgId))
    errors.push('orgId is required (1-64 chars: letters, digits, _ or -)');
  if (!isText(input.name, 100)) errors.push('name is required, max 100 chars');
  if (input.description !== undefined && input.description !== null &&
      (typeof input.description !== 'string' || input.description.length > 500))
    errors.push('description must be a string, max 500 chars');
  return errors;
}

export function validateUser(input = {}) {
  const errors = [];
  if (typeof input.userId !== 'string' || !ID.test(input.userId))
    errors.push('userId is required (1-64 chars: letters, digits, _ or -)');
  if (!isText(input.name, 100)) errors.push('name is required, max 100 chars');
  if (typeof input.email !== 'string' || input.email.length > 254 || !EMAIL.test(input.email.trim()))
    errors.push('email is not valid');
  return errors;
}

export function validateVersion(input = {}) {
  return Number.isInteger(input.version) && input.version >= 1
    ? []
    : ['version is required (positive integer)'];
}

export function validateEmailQuery(email) {
  if (typeof email !== 'string' || email.length === 0) return ['email query parameter is required'];
  if (email.length > 254 || !EMAIL.test(email.trim())) return ['email is not valid'];
  return [];
}
