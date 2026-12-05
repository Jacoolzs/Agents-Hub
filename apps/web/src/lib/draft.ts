// Borrador del compositor que sobrevive a una recarga de reautenticación.
// Sólo sessionStorage (se borra al cerrar la pestaña), por proyecto e identidad, y sólo el texto.
type Identity = { projectId: string; agentId: string };
const key = ({ projectId, agentId }: Identity) => `agents-hub:draft:${projectId}:${agentId}`;

export function stashDraft(who: Identity, text: string): void {
  try {
    if (text.trim()) sessionStorage.setItem(key(who), text);
  } catch {
    // Almacenamiento no disponible: se pierde el borrador, como antes.
  }
}

export function readDraft(who: Identity): string {
  try {
    return sessionStorage.getItem(key(who)) ?? "";
  } catch {
    return "";
  }
}

export function clearDraft(who: Identity): void {
  try {
    sessionStorage.removeItem(key(who));
  } catch {
    // Nada que borrar.
  }
}
