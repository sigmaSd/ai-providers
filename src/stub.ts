// Stands in for what @opencode/ai loads only in Node, when the library is built for a page (vite.config.ts): reading
// files, and the logins a computer keeps for AWS and Google Cloud. Here a key is always given, so none of it runs.

const absent = (): never => {
  throw new Error("Not available outside Node");
};

export const readFile = absent;
export const homedir = absent;
export const join = absent;
export const existsSync = () => false;
export const fromNodeProviderChain = absent;
export class GoogleAuth {
  constructor() {
    absent();
  }
}
export default {};
