// Borrador del compositor que sobrevive a una recarga de reautenticación.
// Sólo sessionStorage (se borra al cerrar la pestaña), por proyecto, y sólo el texto.
const key = (projectId: string) => `agents-hub:draft:${projectId}`;

export function stashDraft(projectId: string, text: string): void {
  try {
    if (text.trim()) sessionStorage.setItem(key(projectId), text);
  } catch {
    // Almacenamiento no disponible: se pierde el borrador, como antes.
  }
}

export function readDraft(projectId: string): string {
  try {
    return sessionStorage.getItem(key(projectId)) ?? "";
  } catch {
    return "";
  }
}

export function clearDraft(projectId: string): void {
  try {
    sessionStorage.removeItem(key(projectId));
  } catch {
    // Nada que borrar.
  }
}
