/** Vite `?worker&inline` import for Electron `file://`-safe worker bundling. */
declare module "./compile.worker.ts?worker&inline" {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}
