// delayed games belong only to the current signed-in document
const delayed = new Set<number>();

export function laterIds(): Set<number> {
  return new Set(delayed);
}

export function putOff(id: number) {
  delayed.add(id);
}
