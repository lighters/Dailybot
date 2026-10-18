export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T>(url: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(
    url,
    body === undefined
      ? method === 'DELETE'
        ? { method, credentials: 'same-origin' }
        : { credentials: 'same-origin' }
      : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = await response.json();
  if (!response.ok) throw new ApiError(data.error ?? '请求失败，请重试', response.status);
  return data;
}
