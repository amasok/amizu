/** `method` が必ず失敗する R2 */
export const broken = (bucket: R2Bucket, method: 'get' | 'put' | 'delete'): R2Bucket =>
  replaced(bucket, method, () => Promise.reject(new Error('r2_down')));

/** `method` だけを差し替えた R2 */
export const replaced = <K extends 'get' | 'put' | 'delete'>(
  bucket: R2Bucket,
  method: K,
  replacement: (...values: Parameters<R2Bucket[K]>) => Promise<unknown>,
): R2Bucket =>
  new Proxy(bucket, {
    get: (target, name) => {
      if (name === method) return replacement;
      const value: unknown = Reflect.get(target, name);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
