// On a phone, animated styles run outside the app's JavaScript. A plain function called there stops the app;
// a browser, types and other tests don't notice. So every function called there needs "worklet" in its first line,
// or its result is worked out before.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "..");
const RUNS_THERE = /^(useAnimatedStyle|useAnimatedProps|useDerivedValue|useAnimatedReaction|useAnimatedScrollHandler|useFrameCallback|runOnUI|scheduleOnUI|withTiming|withSpring|withDelay|withSequence|on(Begin|Start|Update|End|Finalize|Change|Touches\w+))$/;
const LIBRARIES = /node_modules\/(react-native-reanimated|react-native-worklets|typescript)\//;

const isFunction = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);
const isWorklet = (node) =>
  Boolean(node.body && ts.isBlock(node.body) && node.body.statements.some((line) => ts.isExpressionStatement(line) && ts.isStringLiteral(line.expression) && line.expression.text === "worklet"));

function plainCalls(files, options) {
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const found = new Set();

  const look = (source, animated) => {
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        let symbol = checker.getSymbolAtLocation(node.expression);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        const declared = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
        if (declared) {
          const file = declared.getSourceFile().fileName;
          const own = ts.isVariableDeclaration(declared) && declared.initializer ? declared.initializer : declared;
          const inside = file === source.fileName && own.pos >= animated.pos && own.end <= animated.end;
          if (!inside && !isWorklet(own) && !LIBRARIES.test(file)) {
            found.add(`${path.relative(ROOT, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.expression.getText()}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(animated.body);
  };

  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) continue;
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText();
        if (RUNS_THERE.test(name)) {
          for (const argument of node.arguments) {
            if (isFunction(argument)) look(source, argument);
            if (ts.isObjectLiteralExpression(argument)) {
              for (const property of argument.properties) if (property.initializer && isFunction(property.initializer)) look(source, property.initializer);
            }
          }
        }
      }
      if (ts.isFunctionLike(node) && isWorklet(node)) look(source, node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...found];
}

test("animated styles call only functions that can run there", () => {
  const files = execFileSync("git", ["ls-files", "app", "components", "hooks", "lib", "providers"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file) && /reanimated|worklets|gesture-handler/.test(ts.sys.readFile(path.join(ROOT, file)) ?? ""))
    .map((file) => path.join(ROOT, file));
  assert.ok(files.length > 20);
  const { options } = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  assert.deepEqual(plainCalls(files, options), []);
});
