// Un service qui ne répond pas ne doit jamais bloquer une fonction : on abandonne après ce délai.
export const DELAI = 25_000;
export const fetchLimite = (i: RequestInfo | URL, init: RequestInit = {}) => globalThis.fetch(i, { ...init, signal: init.signal ?? AbortSignal.timeout(DELAI) });
// Pas de réponse à temps : on ne sait pas si l'action a été faite
export const sansReponse = (e: unknown) => ["TimeoutError", "AbortError"].includes((e as any)?.name) || e instanceof TypeError;
