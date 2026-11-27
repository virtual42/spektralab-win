/** Compressed thumbnails. Mounted views own and revoke their object URLs. */
class EncodedPreviews<T extends string | Blob> {
  private entries = new Map<string, T>();
  private bytes = 0;

  constructor(private limit: number) {}
  private size(image: T) { return typeof image === 'string' ? image.length * 2 : image.size; }

  get(key: string) {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: string, value: T) {
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.bytes -= this.size(previous);
      this.entries.delete(key);
    }
    const bytes = this.size(value);
    if (bytes > this.limit) return;
    this.entries.set(key, value);
    this.bytes += bytes;
    while (this.bytes > this.limit) {
      const [oldest, removed] = this.entries.entries().next().value!;
      this.entries.delete(oldest);
      this.bytes -= this.size(removed);
    }
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}
export const filmComparisons = new EncodedPreviews<string>(16 * 1024 * 1024);
export const tablePictures = new EncodedPreviews<Blob>(32 * 1024 * 1024);
