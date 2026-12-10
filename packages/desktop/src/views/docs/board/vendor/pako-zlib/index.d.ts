export declare function deflate(data: string | Uint8Array | ArrayBuffer, options?: { level?: number; raw?: boolean; gzip?: boolean }): Uint8Array;
export declare function inflate(data: Uint8Array | ArrayBuffer, options: { to: "string" }): string;
export declare function inflate(data: Uint8Array | ArrayBuffer, options?: { raw?: boolean }): Uint8Array;
declare const _default: { deflate: typeof deflate; inflate: typeof inflate };
export default _default;
