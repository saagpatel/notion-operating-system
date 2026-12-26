import type { DataSourcePageRef } from "../notion/local-portfolio-control-tower-live.js";
type Proof = {
	kind: "inline" | "complete";
	inventory: ReadonlySet<DataSourcePageRef>;
};
const verified = new WeakMap<object, Proof>();
function freezeData(value: unknown, seen = new WeakSet<object>()) {
	if (value === null || typeof value !== "object" || seen.has(value)) return;
	seen.add(value);
	for (const child of Object.values(value)) freezeData(child, seen);
	Object.freeze(value);
}
export async function registerProjectPage(page: DataSourcePageRef) {
	const { consumeProjectPage } =
		await import("../notion/local-portfolio-control-tower-live.js");
	const proof = consumeProjectPage(page);
	if (!proof) throw new Error("Unverified portfolio page");
	freezeData(page);
	verified.set(page, proof);
}
export function pageProof(page: Pick<DataSourcePageRef, "properties">) {
	return verified.get(page)?.kind;
}
export function completeInventory(pages: DataSourcePageRef[]) {
	const first = pages[0];
	if (!first) return pages.length === 0;
	const inventory = verified.get(first)?.inventory;
	return (
		inventory !== undefined &&
		pages.length === inventory.size &&
		new Set(pages).size === inventory.size &&
		pages.every(
			(page) =>
				verified.get(page)?.inventory === inventory && inventory.has(page),
		)
	);
}
