import { copyFile, rm } from "node:fs/promises";

if (process.argv[2] === "create") {
	await copyFile("package-lock.json", "npm-shrinkwrap.json", 1);
} else if (process.argv[2] === "remove") {
	await rm("npm-shrinkwrap.json", { force: true });
} else {
	throw new Error("Expected create or remove");
}
