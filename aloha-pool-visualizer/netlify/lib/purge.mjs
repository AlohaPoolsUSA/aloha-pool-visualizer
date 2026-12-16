import { purgeGalleries } from "./gallery.mjs";
import { imageObjectKey, shouldDelete } from "./images.mjs";

export async function purgeExpired(store, now) {
  const deletedKeys = [];
  const keptKeys = [];
  for await (const page of store.list({ prefix: "images/", paginate: true })) {
    for (const blob of page.blobs) {
      const meta = await store.getMetadata(blob.key);
      const metadata = (meta && meta.metadata) || {};
      if (shouldDelete(metadata, now)) {
        await store.delete(blob.key);
        deletedKeys.push(blob.key);
      } else {
        keptKeys.push(blob.key);
      }
    }
  }
  const galleries = await purgeGalleries(store, now);
  return {
    deleted: deletedKeys.length + galleries.deleted,
    kept: keptKeys.length + galleries.kept,
    deletedKeys: deletedKeys.concat(galleries.deletedKeys),
    keptKeys: keptKeys.concat(galleries.keptKeys),
  };
}

export async function imageExists(store, key) {
  const meta = await store.getMetadata(imageObjectKey(key));
  return meta !== null && meta !== undefined;
}
