import path from "node:path";

import ts from "typescript";

// Reads the code and answers one question: starting at a command, can a write
// to Notion be reached without passing a check for --live? It runs nothing.
//
// It follows every function a command names, and leaves out what stands behind
// `if (live)`, `live && ...`, `live ? ... : ...` or an early exit such as
// `if (!live) return`. A call that passes `live: true` itself opens every such
// check behind it, so the checks there no longer count.
//
// It is a safety net, not a proof. It does not see:
// - a check on another thing's `live`, such as `project.live`
// - a request whose method is not written out, as in fetch(url, { method })
// - a call by computed name, as in sdk.pages["update"]()
// - a flag put together from pieces, as in "--" + "live"
// - a value changed after it was declared, as in `options.live = true`
// - programs other than gh that write, and code loaded while running

export interface UngatedWrite {
	/** What writes, with file and line. */
	write: string;
	/** The functions from the command to the write. */
	via: string[];
}

const SDK_WRITES = new Set([
	"append",
	"create",
	"delete",
	"move",
	"update",
	"updateMarkdown",
]);
// Declared on the NotionApi interface too, where there is no body to follow.
export const CLIENT_WRITES = new Set([
	"archivePage",
	"createPageWithMarkdown",
	"patchPageMarkdown",
	"updatePageProperties",
]);
const WRITE_METHODS = /^(post|patch|put|delete)$/i;
const GH_READS = new Set(["auth token", "repo list"]);
// POST requests that only read.
const READ_ENDPOINT = /\/query\b|["'`/]search\b|\/v1\/messages\b/;

export function createAnalysisProgram(rootNames: string[]): ts.Program {
	const program = ts.createProgram({
		rootNames,
		options: {
			allowJs: true,
			esModuleInterop: true,
			module: ts.ModuleKind.NodeNext,
			moduleResolution: ts.ModuleResolutionKind.NodeNext,
			noEmit: true,
			resolveJsonModule: true,
			skipLibCheck: true,
			strict: true,
			target: ts.ScriptTarget.ES2022,
			types: ["node"],
		},
	});
	// This also links every node to its parent, which the search relies on.
	program.getTypeChecker();
	return program;
}

export function findUngatedWrites(
	program: ts.Program,
	entry: ts.Node,
	/** For a command whose own word for live is `--mode live`. */
	modeIsGate = false,
): UngatedWrite[] {
	const checker = program.getTypeChecker();
	const writes: UngatedWrite[] = [];
	const visited = new Set<string>();
	// `dryRun` alone proves nothing: it is also off when nobody typed a flag. It
	// counts only inside a call whose caller made it from `!live`.
	let dryRunFromLive = false;

	visitBody(entry, false, []);
	return writes;

	function report(node: ts.Node, what: string, via: string[]): void {
		writes.push({ write: `${what} at ${position(node)}`, via });
	}

	function visitBody(node: ts.Node, forced: boolean, via: string[]): void {
		if (ts.isSourceFile(node)) {
			visitStatements(node.statements, forced, via);
			return;
		}
		if (ts.isFunctionLike(node)) {
			for (const parameter of node.parameters) {
				if (parameter.initializer) visit(parameter.initializer, forced, via);
			}
			const body = (node as ts.FunctionLikeDeclaration).body;
			if (body) visit(body, forced, via);
			return;
		}
		visit(node, forced, via);
	}

	function visitStatements(
		statements: ts.NodeArray<ts.Statement>,
		forced: boolean,
		via: string[],
	): void {
		for (const statement of statements) {
			visit(statement, forced, via);
			if (
				!forced &&
				ts.isIfStatement(statement) &&
				alwaysExits(statement.thenStatement) &&
				meansLive(statement.expression, false)
			) {
				return;
			}
		}
	}

	function visit(node: ts.Node, forced: boolean, via: string[]): void {
		if (
			ts.isImportDeclaration(node) ||
			ts.isExportDeclaration(node) ||
			ts.isTypeNode(node) ||
			ts.isInterfaceDeclaration(node) ||
			ts.isTypeAliasDeclaration(node) ||
			// Followed where they are named, not where they are declared.
			ts.isFunctionDeclaration(node) ||
			ts.isClassDeclaration(node)
		) {
			return;
		}
		if (
			ts.isVariableDeclaration(node) &&
			node.initializer &&
			isFunctionExpression(node.initializer)
		) {
			return;
		}
		if (ts.isBlock(node) || ts.isCaseOrDefaultClause(node)) {
			if (ts.isCaseClause(node)) visit(node.expression, forced, via);
			visitStatements(node.statements, forced, via);
			return;
		}
		if (ts.isIfStatement(node)) {
			visit(node.expression, forced, via);
			if (forced || !meansLive(node.expression, true)) {
				visit(node.thenStatement, forced, via);
			}
			if (
				node.elseStatement &&
				(forced || !meansLive(node.expression, false))
			) {
				visit(node.elseStatement, forced, via);
			}
			return;
		}
		if (ts.isConditionalExpression(node)) {
			visit(node.condition, forced, via);
			if (forced || !meansLive(node.condition, true)) {
				visit(node.whenTrue, forced, via);
			}
			if (forced || !meansLive(node.condition, false)) {
				visit(node.whenFalse, forced, via);
			}
			return;
		}
		if (ts.isBinaryExpression(node)) {
			visit(node.left, forced, via);
			const operator = node.operatorToken.kind;
			const guarded =
				(operator === ts.SyntaxKind.AmpersandAmpersandToken &&
					meansLive(node.left, true)) ||
				(operator === ts.SyntaxKind.BarBarToken && meansLive(node.left, false));
			if (forced || !guarded) visit(node.right, forced, via);
			return;
		}

		if (ts.isStringLiteral(node)) {
			if (addsLiveFlag(node)) {
				report(node, `"${node.text}" added to a command`, via);
			}
			return;
		}
		if (ts.isPropertyAssignment(node) && isWriteRequest(node)) {
			report(node, `${node.initializer.getText()} request`, via);
		}

		if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
			if (ts.isCallExpression(node) && isGhWrite(node)) {
				report(node, "gh call", via);
			}
			const opened = forced || callOpensLive(node);
			insideCall(node, () => follow(node.expression, opened, via));
			for (const argument of node.arguments ?? []) {
				visit(argument, forced, via);
			}
			return;
		}
		if (
			ts.isPropertyAccessExpression(node) ||
			ts.isIdentifier(node) ||
			ts.isShorthandPropertyAssignment(node)
		) {
			follow(node, forced, via);
			return;
		}
		ts.forEachChild(node, (child) => visit(child, forced, via));
	}

	/** Goes on in the function that `named` names, if it names one. */
	function follow(
		named: ts.Expression | ts.ShorthandPropertyAssignment,
		forced: boolean,
		via: string[],
	): void {
		if (
			!ts.isIdentifier(named) &&
			!ts.isPropertyAccessExpression(named) &&
			!ts.isShorthandPropertyAssignment(named)
		) {
			visitCallee(named, forced, via);
			return;
		}
		if (ts.isPropertyAccessExpression(named)) {
			visit(named.expression, forced, via);
		}
		const name = ts.isIdentifier(named) ? named.text : named.name.text;
		for (const declaration of declarationsOf(named)) {
			const file = declaration.getSourceFile();
			if (file.fileName.includes("/@notionhq/client/")) {
				if (SDK_WRITES.has(name)) report(named, named.getText(), via);
				continue;
			}
			if (ts.isPropertyAccessExpression(named) && CLIENT_WRITES.has(name)) {
				report(named, name, via);
				continue;
			}
			if (
				program.isSourceFileFromExternalLibrary(file) ||
				file.isDeclarationFile
			) {
				continue;
			}
			const body = functionBehind(declaration);
			if (!body) continue;
			const key = `${file.fileName}:${body.pos}:${forced}:${dryRunFromLive}`;
			if (visited.has(key)) continue;
			visited.add(key);
			visitBody(body, forced, [...via, name]);
		}
	}

	/** A callee that is no plain name, such as a function called on the spot. */
	function visitCallee(
		callee: ts.Expression,
		forced: boolean,
		via: string[],
	): void {
		const node = unwrap(callee);
		if (isFunctionExpression(node)) visitBody(node, forced, via);
		else if (node === callee) visit(node, forced, via);
		else follow(node, forced, via);
	}

	function declarationsOf(
		node:
			| ts.Identifier
			| ts.PropertyAccessExpression
			| ts.ShorthandPropertyAssignment,
	): ts.Declaration[] {
		// In `{ live }` the name stands for the property and for the value; the
		// value is what counts.
		const shorthand = ts.isShorthandPropertyAssignment(node)
			? node
			: ts.isShorthandPropertyAssignment(node.parent)
				? node.parent
				: undefined;
		let symbol = shorthand
			? checker.getShorthandAssignmentValueSymbol(shorthand)
			: checker.getSymbolAtLocation(
					ts.isPropertyAccessExpression(node) ? node.name : node,
				);
		if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
			symbol = checker.getAliasedSymbol(symbol);
		}
		return symbol?.declarations ?? [];
	}

	/** Does `expression` being `value` prove that --live was given? */
	function meansLive(expression: ts.Expression, value: boolean): boolean {
		const node = unwrap(expression);
		if (
			ts.isPrefixUnaryExpression(node) &&
			node.operator === ts.SyntaxKind.ExclamationToken
		) {
			return meansLive(node.operand, !value);
		}
		if (ts.isBinaryExpression(node)) {
			const { left, right } = node;
			switch (node.operatorToken.kind) {
				case ts.SyntaxKind.AmpersandAmpersandToken:
					return value
						? meansLive(left, true) || meansLive(right, true)
						: meansLive(left, false) && meansLive(right, false);
				case ts.SyntaxKind.BarBarToken:
					return value
						? meansLive(left, true) && meansLive(right, true)
						: meansLive(left, false) || meansLive(right, false);
				case ts.SyntaxKind.QuestionQuestionToken:
					// The fallback must not be the value that means live.
					return meansLive(left, value) && isLiteral(right, !value);
				case ts.SyntaxKind.EqualsEqualsEqualsToken:
					return value && isLiveMode(left, right);
				case ts.SyntaxKind.ExclamationEqualsEqualsToken:
					return !value && isLiveMode(left, right);
				default:
					return false;
			}
		}
		if (ts.isConditionalExpression(node)) {
			// Every branch that can give `value` must prove it.
			return [true, false].every((taken) => {
				const branch = taken ? node.whenTrue : node.whenFalse;
				return (
					isLiteral(branch, !value) ||
					meansLive(node.condition, taken) ||
					meansLive(branch, value)
				);
			});
		}
		if (ts.isCallExpression(node)) return callMeansLive(node, value);
		if (ts.isPropertyAccessExpression(node)) {
			return nameMeansLive(node.name.text, value);
		}
		if (!ts.isIdentifier(node)) return false;

		const declaration = declarationsOf(node)[0];
		if (
			declaration &&
			ts.isVariableDeclaration(declaration) &&
			declaration.initializer
		) {
			return (
				(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0 &&
				meansLive(declaration.initializer, value)
			);
		}
		if (
			declaration &&
			(ts.isBindingElement(declaration) || ts.isParameter(declaration)) &&
			declaration.initializer &&
			!isLiteral(declaration.initializer, !value)
		) {
			return false;
		}
		return nameMeansLive(node.text, value);
	}

	function callMeansLive(call: ts.CallExpression, value: boolean): boolean {
		if (value && call.getText() === 'argv.includes("--live")') return true;
		if (!ts.isIdentifier(call.expression)) return false;
		// The registry reads the flag as asBoolean(parsed.options.live).
		if (call.expression.text === "asBoolean") {
			const [flag] = call.arguments;
			return flag !== undefined && meansLive(flag, value);
		}
		// A function that only returns such a check counts as the check.
		const [declaration] = declarationsOf(call.expression);
		if (
			!declaration ||
			!ts.isFunctionDeclaration(declaration) ||
			declaration.body?.statements.length !== 1 ||
			callOpensLive(call)
		) {
			return false;
		}
		const [only] = declaration.body.statements;
		return (
			only !== undefined &&
			ts.isReturnStatement(only) &&
			only.expression !== undefined &&
			insideCall(call, () => meansLive(only.expression!, value))
		);
	}

	/** Runs `search` in what `call` starts, knowing what it passes as dryRun. */
	function insideCall<T>(
		call: ts.CallExpression | ts.NewExpression,
		search: () => T,
	): T {
		const before = dryRunFromLive;
		const given = passedAs(call, ["dryRun"]);
		dryRunFromLive =
			given.length > 0 &&
			given.every((value) => isLiteral(value, true) || meansLive(value, false));
		try {
			return search();
		} finally {
			dryRunFromLive = before;
		}
	}

	function nameMeansLive(name: string, value: boolean): boolean {
		return value
			? name === "live" || name === "isLive"
			: name === "dryRun" && dryRunFromLive;
	}

	/** `mode === "live"`, where that is the command's own gate. */
	function isLiveMode(left: ts.Expression, right: ts.Expression): boolean {
		if (!modeIsGate || !ts.isStringLiteral(right) || right.text !== "live") {
			return false;
		}
		const name = ts.isPropertyAccessExpression(left) ? left.name : left;
		if (!ts.isIdentifier(name) || name.text !== "mode") return false;
		const start = initializerOf(left);
		return !start || !/"live"/.test(start.getText());
	}

	function initializerOf(node: ts.Expression): ts.Expression | undefined {
		if (!ts.isIdentifier(node)) return undefined;
		const [declaration] = declarationsOf(node);
		return declaration && ts.isVariableDeclaration(declaration)
			? declaration.initializer
			: undefined;
	}

	/** A call that turns live on without passing on the user's --live. */
	function callOpensLive(call: ts.CallExpression | ts.NewExpression): boolean {
		return passedAs(call, ["live", "isLive"]).some(
			(value) => !isLiteral(value, false) && !meansLive(value, true),
		);
	}

	/** What `call` passes under one of `names`, by position or in an object. */
	function passedAs(
		call: ts.CallExpression | ts.NewExpression,
		names: string[],
	): ts.Expression[] {
		const parameters = checker.getResolvedSignature(call)?.parameters ?? [];
		return (call.arguments ?? []).flatMap((argument, index) =>
			names.includes(parameters[index]?.name ?? "")
				? [argument]
				: propertiesNamed(argument, names),
		);
	}

	function propertiesNamed(
		argument: ts.Expression,
		names: string[],
	): ts.Expression[] {
		const given = unwrap(argument);
		const node = unwrap(initializerOf(given) ?? given);
		if (!ts.isObjectLiteralExpression(node)) return [];
		return node.properties.flatMap((property) => {
			if (ts.isSpreadAssignment(property)) {
				return propertiesNamed(property.expression, names);
			}
			if (!names.includes(property.name?.getText() ?? "")) return [];
			if (ts.isShorthandPropertyAssignment(property)) return [property.name];
			return ts.isPropertyAssignment(property) ? [property.initializer] : [];
		});
	}

	/** Starts gh with anything that is not known to only read. */
	function isGhWrite(call: ts.CallExpression): boolean {
		const [program, given] = call.arguments;
		if (!program || !ts.isStringLiteral(program) || program.text !== "gh") {
			return false;
		}
		const list = given && unwrap(initializerOf(given) ?? given);
		if (!list || !ts.isArrayLiteralExpression(list)) return true;
		const words = list.elements.map((element) =>
			ts.isStringLiteral(element) ? element.text : "",
		);
		if (GH_READS.has(words.slice(0, 2).join(" "))) return false;
		// `gh api` reads unless a method or a field is given.
		return (
			words[0] !== "api" ||
			list.elements.some(ts.isSpreadElement) ||
			words.some((word) =>
				/^(-[XfF]|--(method|field|raw-field|input))/.test(word),
			)
		);
	}
}

function isLiteral(expression: ts.Expression, value: boolean): boolean {
	return (
		unwrap(expression).kind ===
		(value ? ts.SyntaxKind.TrueKeyword : ts.SyntaxKind.FalseKeyword)
	);
}

function unwrap(expression: ts.Expression): ts.Expression {
	return ts.isParenthesizedExpression(expression) ||
		ts.isAsExpression(expression) ||
		ts.isNonNullExpression(expression)
		? unwrap(expression.expression)
		: expression;
}

function isFunctionExpression(
	node: ts.Node,
): node is ts.ArrowFunction | ts.FunctionExpression {
	return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function functionBehind(declaration: ts.Declaration): ts.Node | undefined {
	if (ts.isClassDeclaration(declaration)) {
		return declaration.members.find(
			(member) => ts.isConstructorDeclaration(member) && member.body,
		);
	}
	if (
		(ts.isVariableDeclaration(declaration) ||
			ts.isPropertyAssignment(declaration) ||
			ts.isPropertyDeclaration(declaration)) &&
		declaration.initializer &&
		isFunctionExpression(declaration.initializer)
	) {
		return declaration.initializer;
	}
	return ts.isFunctionLike(declaration) &&
		(declaration as ts.FunctionLikeDeclaration).body
		? declaration
		: undefined;
}

function alwaysExits(statement: ts.Statement): boolean {
	if (ts.isBlock(statement)) {
		const last = statement.statements.at(-1);
		return last !== undefined && alwaysExits(last);
	}
	return (
		ts.isReturnStatement(statement) ||
		ts.isThrowStatement(statement) ||
		ts.isContinueStatement(statement) ||
		(ts.isExpressionStatement(statement) &&
			statement.expression.getText().startsWith("process.exit("))
	);
}

/** `--live`, or `live` after `--mode`, in a list of arguments. */
function addsLiveFlag(node: ts.StringLiteral): boolean {
	let list: readonly ts.Expression[];
	if (ts.isArrayLiteralExpression(node.parent)) {
		// This list tells the reader what a live run needs; nothing runs it.
		const property = node.parent.parent;
		if (
			ts.isPropertyAssignment(property) &&
			property.name.getText() === "live_requires"
		) {
			return false;
		}
		list = node.parent.elements;
	} else if (
		ts.isCallExpression(node.parent) &&
		ts.isPropertyAccessExpression(node.parent.expression) &&
		/^(push|unshift)$/.test(node.parent.expression.name.text)
	) {
		list = node.parent.arguments;
	} else {
		return false;
	}
	if (node.text === "--live") return true;
	const before = list[list.indexOf(node) - 1];
	return (
		node.text === "live" &&
		before !== undefined &&
		ts.isStringLiteral(before) &&
		before.text === "--mode"
	);
}

function isWriteRequest(node: ts.PropertyAssignment): boolean {
	if (
		node.name.getText() !== "method" ||
		!ts.isStringLiteral(node.initializer) ||
		!WRITE_METHODS.test(node.initializer.text)
	) {
		return false;
	}
	const call = ts.findAncestor(node, ts.isCallExpression);
	return !READ_ENDPOINT.test(call?.getText() ?? "");
}

function position(node: ts.Node): string {
	const file = node.getSourceFile();
	const { line } = file.getLineAndCharacterOfPosition(node.getStart());
	return `${path.relative(process.cwd(), file.fileName)}:${line + 1}`;
}
