const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const { pipeline } = require("node:stream/promises");
const axios = require("axios");
const archiver = require("archiver");
const { getObjectStream, objectExists } = require("./wasabiStorage.service");

const ZIP_COMPRESSION_LEVEL = Math.max(
  0,
  Math.min(9, Number(process.env.QC_IMAGE_DOWNLOAD_ZIP_LEVEL || 0) || 0),
);
const DOWNLOAD_CONCURRENCY = Math.max(
  1,
  Number(process.env.QC_IMAGE_DOWNLOAD_CONCURRENCY || 4) || 4,
);

const normalizeText = (value) => String(value ?? "").trim();

const sanitizeFileBaseName = (value = "", fallback = "qc-image") => {
  const normalized = normalizeText(value)
    .replace(/\.[^.]+$/u, "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/gu, "-")
    .replace(/\s+/gu, " ")
    .replace(/^-+|-+$/gu, "")
    .trim();

  return normalized || fallback;
};

const sanitizeFileExtension = (value = "", fallback = ".jpg") => {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return fallback;

  const withLeadingDot = normalized.startsWith(".")
    ? normalized
    : `.${normalized}`;
  const safeExtension = withLeadingDot.replace(/[^.a-z0-9]/gu, "");

  if (!safeExtension || safeExtension === ".") {
    return fallback;
  }

  return safeExtension.slice(0, 10);
};

const buildArchiveEntryName = (image = {}, index = 0, storageKey = "") => {
  const originalName = normalizeText(image?.originalName);
  const storageKeyName = path.basename(
    normalizeText(storageKey || image?.key || ""),
  );
  const candidateName =
    originalName || storageKeyName || `qc-image-${index + 1}.jpg`;
  const candidateExtension =
    path.extname(storageKeyName) || path.extname(candidateName) || ".jpg";

  return `${sanitizeFileBaseName(candidateName, `qc-image-${index + 1}`)}${sanitizeFileExtension(candidateExtension)}`;
};

const ensureUniqueArchiveEntryName = (fileName = "", usedNames = new Set()) => {
  const extension = path.extname(fileName);
  const baseName = extension ? fileName.slice(0, -extension.length) : fileName;
  let nextName = fileName;
  let duplicateIndex = 2;

  while (usedNames.has(nextName.toLowerCase())) {
    nextName = `${baseName} (${duplicateIndex})${extension}`;
    duplicateIndex += 1;
  }

  usedNames.add(nextName.toLowerCase());
  return nextName;
};

const buildArchiveFileName = (archiveLabel = "") => {
  const safeLabel = sanitizeFileBaseName(archiveLabel, "qc-images")
    .toLowerCase()
    .replace(/\s+/gu, "-")
    .slice(0, 80);
  const dateStamp = new Date().toISOString().slice(0, 10);

  return `${safeLabel || "qc-images"}-${dateStamp}.zip`;
};

const createTempArchivePath = (archiveLabel = "") => {
  const safeLabel = sanitizeFileBaseName(archiveLabel, "qc-images")
    .toLowerCase()
    .replace(/\s+/gu, "-")
    .slice(0, 40);
  const suffix = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  return path.join(os.tmpdir(), `${safeLabel || "qc-images"}-${suffix}.zip`);
};

const mapWithConcurrencyLimit = async (
  items = [],
  concurrencyLimit = 1,
  mapper = async (item) => item,
) => {
  const safeItems = Array.isArray(items) ? items : [];
  const safeConcurrencyLimit = Math.max(1, Number(concurrencyLimit) || 1);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(safeConcurrencyLimit, safeItems.length) },
    () =>
      (async () => {
        while (true) {
          const currentIndex = nextIndex;
          nextIndex += 1;

          if (currentIndex >= safeItems.length) {
            return;
          }

          await mapper(
            safeItems[currentIndex],
            currentIndex,
          );
        }
      })(),
  );

  await Promise.all(workers);
};

const getLegacyUrlStream = async (url = "") => {
  const normalizedUrl = normalizeText(url);
  if (!normalizedUrl) {
    throw new Error("Legacy QC image URL is missing");
  }

  const response = await axios.get(normalizedUrl, {
    responseType: "stream",
    timeout: 30000,
  });

  return {
    stream: response.data,
  };
};

const fetchQcImageContent = async (
  image = {},
  {
    objectExistsFn = objectExists,
    getObjectStreamFn = getObjectStream,
  } = {},
) => {
  const sourceKey = normalizeText(image?.storage?.source_key || "");
  if (sourceKey && await objectExistsFn(sourceKey)) {
    return {
      ...(await getObjectStreamFn(sourceKey)),
      storageKey: sourceKey,
    };
  }

  const storageKey = normalizeText(
    image?.key ||
      image?.preview?.key ||
      image?.thumbnail?.key ||
      image?.thumbnail_key ||
      "",
  );
  if (storageKey) {
    return {
      ...(await getObjectStreamFn(storageKey)),
      storageKey,
    };
  }

  const legacyUrl = normalizeText(image?.url || image?.link || "");
  if (legacyUrl) {
    return getLegacyUrlStream(legacyUrl);
  }

  throw new Error("QC image storage reference is missing");
};

const streamQcImagesArchive = async ({
  images = [],
  archiveLabel = "",
  outputStream = null,
  fetchImageContent = fetchQcImageContent,
  concurrency = DOWNLOAD_CONCURRENCY,
} = {}) => {
  const safeImages = Array.isArray(images) ? images.filter(Boolean) : [];
  if (safeImages.length === 0) {
    throw new Error("Select at least one QC image to download");
  }

  if (!outputStream || typeof outputStream.write !== "function") {
    throw new Error("A writable archive output stream is required");
  }

  const stagingDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), "oms-qc-download-"));
  const archive = archiver("zip", {
    store: ZIP_COMPRESSION_LEVEL === 0,
    zlib: { level: ZIP_COMPRESSION_LEVEL },
  });
  archive.on("warning", (error) => archive.destroy(error));
  const usedNames = new Set();
  const failures = [];
  let downloadedCount = 0;
  const safeConcurrency = Math.max(1, Number(concurrency) || DOWNLOAD_CONCURRENCY);

  const appendImages = async () => {
    await mapWithConcurrencyLimit(safeImages, safeConcurrency, async (image, index) => {
      if (archive.destroyed) return;

      const imagePath = path.join(stagingDirectory, String(index));
      let storageKey;
      try {
        const object = await fetchImageContent(image);
        storageKey = object.storageKey;
        // Finish reading each object before adding it, so a failed transfer
        // can go in the error manifest without corrupting the ZIP.
        await pipeline(object.stream, fs.createWriteStream(imagePath));
      } catch (error) {
        const entryName = buildArchiveEntryName(image, index);
        failures.push(`${entryName}: ${error?.message || "Failed to load image from storage"}`);
        return;
      }

      if (archive.destroyed) return;
      const entryName = ensureUniqueArchiveEntryName(
        buildArchiveEntryName(image, index, storageKey),
        usedNames,
      );
      archive.file(imagePath, { name: entryName, store: true });
      downloadedCount += 1;
    });

    if (archive.destroyed) return;

    if (failures.length > 0) {
      archive.append(
        Buffer.from(
          [
            downloadedCount === 0
              ? "The selected QC images could not be added to this archive."
              : "Some selected QC images could not be added to this archive.",
            "",
            ...failures,
          ].join("\n"),
          "utf8",
        ),
        { name: "_download-errors.txt", store: true },
      );
    }

    archive.finalize().catch((error) => archive.destroy(error));
  };

  try {
    // Wait for in-flight downloads to close before deleting their temp files,
    // including when the ZIP output fails or is canceled.
    const results = await Promise.allSettled([
      pipeline(archive, outputStream).catch((error) => {
        archive.abort();
        throw error;
      }),
      appendImages().catch((error) => {
        archive.destroy(error);
        throw error;
      }),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;

    return {
      archiveFileName: buildArchiveFileName(archiveLabel),
      downloadedCount,
      failedCount: failures.length,
      archiveBytes: archive.pointer(),
    };
  } finally {
    await fsp.rm(stagingDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
};

const createQcImagesArchiveFile = async ({
  images = [],
  archiveLabel = "",
  fetchImageContent = fetchQcImageContent,
  concurrency = DOWNLOAD_CONCURRENCY,
} = {}) => {
  const archivePath = createTempArchivePath(archiveLabel);
  const archiveFile = await fsp.open(archivePath, "wx");
  const outputStream = archiveFile.createWriteStream();

  try {
    const result = await streamQcImagesArchive({
      images,
      archiveLabel,
      outputStream,
      fetchImageContent,
      concurrency,
    });
    if (Number(result?.downloadedCount || 0) <= 0) {
      throw new Error("Selected QC images could not be loaded from storage");
    }

    const stats = await fsp.stat(archivePath);
    const archiveSize = Number(stats?.size || 0);

    if (archiveSize < 22) {
      throw new Error("Generated QC image archive is empty or incomplete");
    }

    return {
      ...result,
      archivePath,
      archiveSize,
    };
  } catch (error) {
    outputStream.destroy();
    await fsp.rm(archivePath, { force: true }).catch(() => {});
    throw error;
  }
};

module.exports = {
  buildArchiveFileName,
  createQcImagesArchiveFile,
  streamQcImagesArchive,
  __test__: {
    buildArchiveEntryName,
    createQcImagesArchiveFile,
    ensureUniqueArchiveEntryName,
    fetchQcImageContent,
    streamQcImagesArchive,
  },
};
