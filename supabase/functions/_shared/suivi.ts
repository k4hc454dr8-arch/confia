// Chaque fonction annonce sa version : outils/versions.py compare le serveur en ligne avec ce dossier.
export const suivi = (version: string, fn: (req: Request) => Response | Promise<Response>) => async (req: Request) => {
  const r = await fn(req);
  r.headers.set("x-confia-version", version);
  return r;
};
