import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A message row keeps its element while `rowInputs` is unchanged. A value the
 * row reads but `rowInputs` misses would leave that row showing stale state,
 * so this reads the source and lists every value the row takes from outside.
 */
function readRowInputs() {
  const path = join(__dirname, "MessageList.tsx");
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );

  let row: ts.ArrowFunction | undefined;
  const findRow = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText() === "displayedMessages.map" &&
      node.arguments[0] &&
      ts.isArrowFunction(node.arguments[0])
    ) {
      row = node.arguments[0];
      return;
    }
    ts.forEachChild(node, findRow);
  };
  findRow(source);
  if (!row) throw new Error("The message row callback was not found");

  let list: ts.Node = row;
  while (!ts.isFunctionDeclaration(list)) list = list.parent;

  const declaredNames = (root: ts.Node, skip?: ts.Node) => {
    const names = new Set<string>();
    const addBinding = (name: ts.BindingName) => {
      if (ts.isIdentifier(name)) names.add(name.text);
      else
        for (const element of name.elements)
          if (!ts.isOmittedExpression(element)) addBinding(element.name);
    };
    const visit = (node: ts.Node) => {
      if (node === skip) return;
      if (ts.isVariableDeclaration(node) || ts.isParameter(node))
        addBinding(node.name);
      if (ts.isFunctionDeclaration(node) && node.name && node !== root)
        names.add(node.name.text);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(root, visit);
    return names;
  };
  const listNames = declaredNames(list, row);
  const rowNames = declaredNames(row);

  const isReference = (node: ts.Identifier) => {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node)
      return false;
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
    if (ts.isJsxAttribute(parent)) return false;
    if (ts.isBindingElement(parent) && parent.propertyName === node)
      return false;
    if (
      (ts.isVariableDeclaration(parent) ||
        ts.isParameter(parent) ||
        ts.isBindingElement(parent)) &&
      parent.name === node
    )
      return false;
    return true;
  };

  const reads = new Map<string, ts.Identifier[]>();
  const visit = (node: ts.Node) => {
    if (
      ts.isIdentifier(node) &&
      isReference(node) &&
      listNames.has(node.text) &&
      !rowNames.has(node.text)
    ) {
      reads.set(node.text, [...(reads.get(node.text) ?? []), node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(row.body);

  let inputs: string[] | undefined;
  let rowKey: ts.VariableDeclaration | undefined;
  const findInputs = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (node.name.text === "rowKey") rowKey = node;
      if (
        node.name.text === "rowInputs" &&
        node.initializer &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        inputs = node.initializer.elements.map((element) => element.getText());
      }
    }
    ts.forEachChild(node, findInputs);
  };
  findInputs(row.body);
  if (!inputs || !rowKey) throw new Error("rowInputs or rowKey is missing");

  return {
    inputs,
    reads,
    params: row.parameters.map((parameter) => parameter.name.getText()),
    rowKey,
  };
}

describe("MessageList row inputs", () => {
  const { inputs, reads, params, rowKey } = readRowInputs();

  it("lists every value a row reads from the list, so a change redraws it", () => {
    const missing = [...reads.keys()]
      .filter((name) => !["displayedMessages", "rowElements"].includes(name))
      .filter((name) => !inputs.includes(name));

    expect(missing).toEqual([]);
  });

  it("lists the row's own message, position and key", () => {
    expect(inputs).toEqual(expect.arrayContaining([...params, "rowKey"]));
  });

  it("reads the whole list only to compute the row key", () => {
    // The list changes on every streamed chunk; a row may depend on it only
    // through `rowKey`, which is an input.
    for (const node of reads.get("displayedMessages") ?? []) {
      let parent: ts.Node = node;
      while (parent !== rowKey && parent.parent) parent = parent.parent;
      expect(parent).toBe(rowKey);
    }
  });

  it("lists only names the row really reads", () => {
    const extra = inputs.filter(
      (name) => !reads.has(name) && ![...params, "rowKey"].includes(name),
    );

    expect(extra).toEqual([]);
  });
});
