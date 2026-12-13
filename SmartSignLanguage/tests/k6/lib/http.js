import { check, fail } from "k6";

export function bearerHeaders(token) {
  return { headers: { Authorization: `Bearer ${token}` } };
}

export function jsonHeaders(token) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return { headers };
}

export function expectStatus(response, status, label) {
  const matched = check(response, {
    [`${label}: HTTP ${status}`]: (result) => result.status === status,
  });
  if (!matched) fail(`${label}: expected HTTP ${status}, received ${response.status}`);
}

export function parseJson(response, label) {
  try {
    return JSON.parse(response.body);
  } catch {
    check(response, { [`${label}: valid JSON`]: () => false });
    fail(`${label}: response is not valid JSON`);
  }
}
