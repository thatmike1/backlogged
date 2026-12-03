function ownerNumber(owner: number) {
  if (!Number.isSafeInteger(owner) || owner < 1) throw new Error("Invalid library owner.");
  return String(owner);
}

/** an omitted owner is reserved for offline single-library tools and legacy fixtures */
export function ownerFilter(owner: number | undefined, alias?: string) {
  return owner === undefined ? "1" : `${alias ? alias + "." : ""}account_id = ${ownerNumber(owner)}`;
}

export function ownerInsert(owner: number | undefined) {
  return owner === undefined ? { column: "", value: "" }
    : { column: "account_id, ", value: ownerNumber(owner) + ", " };
}
