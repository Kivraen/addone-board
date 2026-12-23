// A link opened while signed out leads to sign-in first. This keeps where it was going,
// until the person is in.
let returnPath: string | null = null;

export function rememberReturnPath(path: string) {
  returnPath = path;
}

export function getReturnPath() {
  return returnPath ?? "/";
}

export function clearReturnPath() {
  returnPath = null;
}
