/** Vite `?url` import of the pdf.js worker (desktop env.d.ts does not pull in vite/client types). */
declare module "pdfjs-dist/build/pdf.worker.min.mjs?url" {
  const src: string;
  export default src;
}
