# VSL catalog media

Learn, Lookup, and Translate default to ASL. Choosing VSL uses the 50 vocabulary labels from the T18 model mapping. Translate matches the longest known phrases in input order and plays available videos.

Set `VSL_CATALOG_MANIFEST` to the path of a local JSON manifest and restart the web server to publish footage you are authorized to distribute. This is an example layout, using a path that must exist in your installation.

```json
{
  "entries": [
    {
      "word": "anh em",
      "aliases": [],
      "description": "Catalog entry for anh em.",
      "video": "clips/anh-em.mp4"
    }
  ]
}
```

The web server validates the manifest at startup. Each optional video must be a local MP4 or WebM under the manifest directory, including after resolving symlinks. Adding a word already in the model catalog adds media and metadata to that entry. A new word adds a catalog entry. Omitting `video` publishes vocabulary with a missing-media status. Keep the manifest directory under application operator control and ensure each clip actually depicts the assigned VSL word.

The demo catalog includes one clip for each of the 50 labels, selected from the dataset recorded in T03. `start-dev.sh` picks up `demo-data/vsl/catalog.json` when it exists and no other manifest has been configured.
