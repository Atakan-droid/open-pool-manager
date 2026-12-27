// Pure rules for the questions an agent asks, shared by the page and the tests.

const empty = (value) => value === undefined || value === '' || (Array.isArray(value) && !value.length);

/** Fields can depend on earlier answers; a field hidden this way is neither shown nor sent. */
export function visibleFields(fields, values) {
  const shown = [];
  for (const field of fields) {
    const holds = ({ key, op, value }) => {
      const current = shown.some((f) => f.key === key) ? values[key] : undefined;
      const match = Array.isArray(current) ? current.includes(value) : current === value;
      return op === 'neq' ? !match : match;
    };
    if ((field.when || []).every(holds)) shown.push(field);
  }
  return shown;
}

/** Turns what the user entered into OpenCode's answer, or says what is still missing. */
export function buildAnswer(fields, values) {
  const answer = {};
  let asked = 0;
  for (const field of visibleFields(fields, values)) {
    if (field.type === 'external') continue;
    const name = field.title || field.description || field.key;
    let value = values[field.key];
    if (typeof value === 'string') value = value.trim();
    if (!field.hidden) asked++;
    if (empty(value)) {
      if (field.required) return { error: `“${name}” yanıtsız kaldı` };
      continue;
    }
    if (field.type === 'number' || field.type === 'integer') {
      value = Number(value);
      if (!Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))) return { error: `“${name}” için geçerli bir sayı yazın` };
    }
    answer[field.key] = value;
  }
  if (asked && !Object.keys(answer).length) return { error: 'En az bir soruyu yanıtlayın' };
  return { answer };
}
