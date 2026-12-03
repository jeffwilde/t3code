export interface UpdateManifestFile {
  readonly url: string;
  readonly sha512: string;
  readonly size: number;
}

export type UpdateManifestScalar = string | number | boolean;

/**
 * What one client build says about session servers it must not replace.
 * Absent on a normal release.
 */
export interface ClientReleaseBackend {
  readonly minServerVersion?: string;
  readonly brokenServerVersions?: readonly string[];
  readonly orchestrationProtocol?: number;
}

export interface UpdateManifest {
  readonly version: string;
  readonly releaseDate: string;
  readonly files: ReadonlyArray<UpdateManifestFile>;
  readonly extras: Readonly<Record<string, UpdateManifestScalar>>;
  readonly backend?: ClientReleaseBackend;
}

const CLIENT_RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function clientReleaseVersion(value: string, label: string): string {
  const version = value.trim();
  if (!CLIENT_RELEASE_VERSION.test(version) || version.length > 64) {
    throw new Error(`${label} must be a session-server version.`);
  }
  return version;
}

/** The `backend` object an update announcement carries. An empty declaration is refused. */
export function parseClientReleaseBackend(value: unknown): ClientReleaseBackend {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("A session-server constraint must be an object.");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (
      key !== "minServerVersion" &&
      key !== "brokenServerVersions" &&
      key !== "orchestrationProtocol"
    ) {
      throw new Error(`A session-server constraint cannot include '${key}'.`);
    }
  }
  const minServerVersion =
    record.minServerVersion === undefined
      ? undefined
      : clientReleaseVersion(String(record.minServerVersion), "minServerVersion");
  let brokenServerVersions: string[] | undefined;
  if (record.brokenServerVersions !== undefined) {
    if (!Array.isArray(record.brokenServerVersions) || record.brokenServerVersions.length === 0) {
      throw new Error("brokenServerVersions must list at least one version.");
    }
    if (record.brokenServerVersions.length > 16) {
      throw new Error("brokenServerVersions lists too many versions.");
    }
    brokenServerVersions = record.brokenServerVersions
      .map((version) => clientReleaseVersion(String(version), "brokenServerVersions"))
      .toSorted();
    if (new Set(brokenServerVersions).size !== brokenServerVersions.length) {
      throw new Error("brokenServerVersions repeats a version.");
    }
  }
  let orchestrationProtocol: number | undefined;
  if (record.orchestrationProtocol !== undefined) {
    if (
      typeof record.orchestrationProtocol !== "number" ||
      !Number.isInteger(record.orchestrationProtocol) ||
      record.orchestrationProtocol < 1 ||
      record.orchestrationProtocol > 1_000_000
    ) {
      throw new Error("orchestrationProtocol must be a positive integer.");
    }
    orchestrationProtocol = record.orchestrationProtocol;
  }
  if (
    minServerVersion === undefined &&
    brokenServerVersions === undefined &&
    orchestrationProtocol === undefined
  ) {
    throw new Error("A session-server constraint declares nothing.");
  }
  return {
    ...(brokenServerVersions === undefined ? {} : { brokenServerVersions }),
    ...(minServerVersion === undefined ? {} : { minServerVersion }),
    ...(orchestrationProtocol === undefined ? {} : { orchestrationProtocol }),
  };
}

interface MutableUpdateManifestFile {
  url?: string;
  sha512?: string;
  size?: number;
}

function stripSingleQuotes(value: string): string {
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseFileRecord(
  currentFile: MutableUpdateManifestFile | null,
  sourcePath: string,
  lineNumber: number,
  platformLabel: string,
): UpdateManifestFile | null {
  if (currentFile === null) {
    return null;
  }
  if (
    typeof currentFile.url !== "string" ||
    typeof currentFile.sha512 !== "string" ||
    typeof currentFile.size !== "number"
  ) {
    throw new Error(
      `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: incomplete file entry.`,
    );
  }
  return {
    url: currentFile.url,
    sha512: currentFile.sha512,
    size: currentFile.size,
  };
}

function parseScalarValue(rawValue: string): UpdateManifestScalar {
  const trimmed = rawValue.trim();
  const isQuoted = trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2;
  const value = isQuoted ? trimmed.slice(1, -1).replace(/''/g, "'") : trimmed;
  if (isQuoted) return value;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return Number(value);
  }
  return value;
}

export function parseUpdateManifest(
  raw: string,
  sourcePath: string,
  platformLabel: string,
): UpdateManifest {
  const lines = raw.split(/\r?\n/);
  const files: UpdateManifestFile[] = [];
  const extras: Record<string, UpdateManifestScalar> = {};
  let version: string | null = null;
  let releaseDate: string | null = null;
  let backend: ClientReleaseBackend | undefined;
  let inFiles = false;
  let parsingBackend = false;
  const backendLines: string[] = [];
  let currentFile: MutableUpdateManifestFile | null = null;

  const finishBackend = (lineNumber: number) => {
    if (!parsingBackend) return;
    parsingBackend = false;
    if (backend !== undefined) {
      throw new Error(
        `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: repeated backend.`,
      );
    }
    backend = parseBackendBlock(backendLines, sourcePath, platformLabel, lineNumber);
    backendLines.length = 0;
  };

  for (const [index, rawLine] of lines.entries()) {
    const lineNumber = index + 1;
    const line = rawLine.trimEnd();
    if (line.length === 0) continue;
    if (parsingBackend && (line.startsWith(" ") || line.startsWith("\t"))) {
      backendLines.push(line.trim());
      continue;
    }
    finishBackend(lineNumber);

    const fileUrlMatch = line.match(/^  - url:\s*(.+)$/);
    if (fileUrlMatch?.[1]) {
      const finalized = parseFileRecord(currentFile, sourcePath, lineNumber, platformLabel);
      if (finalized) files.push(finalized);
      currentFile = { url: stripSingleQuotes(fileUrlMatch[1].trim()) };
      inFiles = true;
      continue;
    }

    const fileShaMatch = line.match(/^    sha512:\s*(.+)$/);
    if (fileShaMatch?.[1]) {
      if (currentFile === null) {
        throw new Error(
          `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: sha512 without a file entry.`,
        );
      }
      currentFile.sha512 = stripSingleQuotes(fileShaMatch[1].trim());
      continue;
    }

    const fileSizeMatch = line.match(/^    size:\s*(\d+)$/);
    if (fileSizeMatch?.[1]) {
      if (currentFile === null) {
        throw new Error(
          `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: size without a file entry.`,
        );
      }
      currentFile.size = Number(fileSizeMatch[1]);
      continue;
    }

    if (line === "files:") {
      inFiles = true;
      continue;
    }

    if (line === "backend:") {
      const finalizedBackendFile = parseFileRecord(
        currentFile,
        sourcePath,
        lineNumber,
        platformLabel,
      );
      if (finalizedBackendFile) files.push(finalizedBackendFile);
      currentFile = null;
      inFiles = false;
      parsingBackend = true;
      continue;
    }

    if (inFiles && currentFile !== null) {
      const finalized = parseFileRecord(currentFile, sourcePath, lineNumber, platformLabel);
      if (finalized) files.push(finalized);
      currentFile = null;
    }
    inFiles = false;

    const topLevelMatch = line.match(/^([A-Za-z][A-Za-z0-9]*):\s*(.+)$/);
    if (!topLevelMatch?.[1] || topLevelMatch[2] === undefined) {
      throw new Error(
        `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: unsupported line '${line}'.`,
      );
    }

    const [, key, rawValue] = topLevelMatch;
    const value = parseScalarValue(rawValue);

    if (key === "version") {
      if (typeof value !== "string") {
        throw new Error(
          `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: version must be a string.`,
        );
      }
      version = value;
      continue;
    }

    if (key === "releaseDate") {
      if (typeof value !== "string") {
        throw new Error(
          `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: releaseDate must be a string.`,
        );
      }
      releaseDate = value;
      continue;
    }

    if (key === "path" || key === "sha512") {
      continue;
    }

    extras[key] = value;
  }

  finishBackend(lines.length);
  const finalized = parseFileRecord(currentFile, sourcePath, lines.length, platformLabel);
  if (finalized) files.push(finalized);

  if (!version) {
    throw new Error(`Invalid ${platformLabel} update manifest at ${sourcePath}: missing version.`);
  }
  if (!releaseDate) {
    throw new Error(
      `Invalid ${platformLabel} update manifest at ${sourcePath}: missing releaseDate.`,
    );
  }
  if (files.length === 0) {
    throw new Error(`Invalid ${platformLabel} update manifest at ${sourcePath}: missing files.`);
  }

  return {
    version,
    releaseDate,
    files,
    extras,
    ...(backend === undefined ? {} : { backend }),
  };
}

function parseBackendBlock(
  lines: ReadonlyArray<string>,
  sourcePath: string,
  platformLabel: string,
  lineNumber: number,
): ClientReleaseBackend {
  const record: Record<string, unknown> = {};
  let broken: string[] | undefined;
  for (const line of lines) {
    const item = line.match(/^- (.+)$/);
    if (item?.[1]) {
      if (broken === undefined) {
        throw new Error(
          `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: version outside brokenServerVersions.`,
        );
      }
      broken.push(parseScalarValue(item[1]) as string);
      continue;
    }
    const field = line.match(/^([A-Za-z][A-Za-z0-9]*):\s*(.*)$/);
    if (!field?.[1]) {
      throw new Error(
        `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: unsupported backend line '${line}'.`,
      );
    }
    if (field[1] === "brokenServerVersions") {
      broken = [];
      record.brokenServerVersions = broken;
      continue;
    }
    record[field[1]] = parseScalarValue(field[2] ?? "");
  }
  try {
    return parseClientReleaseBackend(record);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid session-server constraint";
    throw new Error(
      `Invalid ${platformLabel} update manifest at ${sourcePath}:${lineNumber}: ${message}`,
    );
  }
}

function mergeExtras(
  primary: Readonly<Record<string, UpdateManifestScalar>>,
  secondary: Readonly<Record<string, UpdateManifestScalar>>,
  platformLabel: string,
): Record<string, UpdateManifestScalar> {
  const merged: Record<string, UpdateManifestScalar> = { ...primary };

  for (const [key, value] of Object.entries(secondary)) {
    const existing = merged[key];
    if (existing !== undefined && existing !== value) {
      throw new Error(
        `Cannot merge ${platformLabel} update manifests: conflicting '${key}' values ('${existing}' vs '${value}').`,
      );
    }
    merged[key] = value;
  }

  return merged;
}

function mergeBackend(
  primary: ClientReleaseBackend | undefined,
  secondary: ClientReleaseBackend | undefined,
  platformLabel: string,
): ClientReleaseBackend | undefined {
  if (primary === undefined && secondary === undefined) return undefined;
  if (primary === undefined || secondary === undefined) {
    throw new Error(
      `Cannot merge ${platformLabel} update manifests: the session-server constraint is missing from one architecture.`,
    );
  }
  if (JSON.stringify(primary) !== JSON.stringify(secondary)) {
    throw new Error(
      `Cannot merge ${platformLabel} update manifests: conflicting session-server constraints.`,
    );
  }
  return primary;
}

export function mergeUpdateManifests(
  primary: UpdateManifest,
  secondary: UpdateManifest,
  platformLabel: string,
): UpdateManifest {
  if (primary.version !== secondary.version) {
    throw new Error(
      `Cannot merge ${platformLabel} update manifests with different versions (${primary.version} vs ${secondary.version}).`,
    );
  }

  const filesByUrl = new Map<string, UpdateManifestFile>();
  for (const file of [...primary.files, ...secondary.files]) {
    const existing = filesByUrl.get(file.url);
    if (existing && (existing.sha512 !== file.sha512 || existing.size !== file.size)) {
      throw new Error(
        `Cannot merge ${platformLabel} update manifests: conflicting file entry for ${file.url}.`,
      );
    }
    filesByUrl.set(file.url, file);
  }

  return {
    version: primary.version,
    releaseDate:
      primary.releaseDate >= secondary.releaseDate ? primary.releaseDate : secondary.releaseDate,
    files: [...filesByUrl.values()],
    extras: mergeExtras(primary.extras, secondary.extras, platformLabel),
    ...(() => {
      const backend = mergeBackend(primary.backend, secondary.backend, platformLabel);
      return backend === undefined ? {} : { backend };
    })(),
  };
}

function backendBlock(backend: ClientReleaseBackend): string[] {
  const lines = ["backend:"];
  if (backend.minServerVersion !== undefined) {
    lines.push(`  minServerVersion: ${quoteYamlString(backend.minServerVersion)}`);
  }
  if (backend.brokenServerVersions !== undefined && backend.brokenServerVersions.length > 0) {
    lines.push("  brokenServerVersions:");
    for (const version of backend.brokenServerVersions) {
      lines.push(`    - ${quoteYamlString(version)}`);
    }
  }
  if (backend.orchestrationProtocol !== undefined) {
    lines.push(`  orchestrationProtocol: ${backend.orchestrationProtocol}`);
  }
  return lines;
}

/** Insert `backend` into an updater manifest, leaving every other line as it was. */
export function stampUpdateManifest(raw: string, backend: ClientReleaseBackend): string {
  const normalized = raw.replace(/\r\n/g, "\n");
  const source = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const kept: string[] = [];
  let skipping = false;
  for (const line of source.split("\n")) {
    if (skipping) {
      if (line.startsWith(" ") || line.startsWith("\t") || line.length === 0) continue;
      skipping = false;
    }
    if (line === "backend:") {
      skipping = true;
      continue;
    }
    kept.push(line);
  }
  const block = backendBlock(backend);
  const releaseDate = kept.findIndex((line) => line.startsWith("releaseDate:"));
  if (releaseDate === -1) {
    kept.push(...block);
  } else {
    kept.splice(releaseDate, 0, ...block);
  }
  return `${kept.join("\n")}\n`;
}

function quoteYamlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function serializeScalarValue(value: UpdateManifestScalar): string {
  if (typeof value === "string") {
    return quoteYamlString(value);
  }
  return String(value);
}

export function serializeUpdateManifest(
  manifest: UpdateManifest,
  options: {
    readonly platformLabel: string;
  },
): string {
  const lines = [`version: ${quoteYamlString(manifest.version)}`, "files:"];

  for (const file of manifest.files) {
    lines.push(`  - url: ${file.url}`);
    lines.push(`    sha512: ${file.sha512}`);
    lines.push(`    size: ${file.size}`);
  }

  if (manifest.backend !== undefined) {
    lines.push(...backendBlock(manifest.backend));
  }

  for (const key of Object.keys(manifest.extras).toSorted()) {
    const value = manifest.extras[key];
    if (value === undefined) {
      throw new Error(
        `Cannot serialize ${options.platformLabel} update manifest: missing value for '${key}'.`,
      );
    }
    lines.push(`${key}: ${serializeScalarValue(value)}`);
  }

  lines.push(`releaseDate: ${quoteYamlString(manifest.releaseDate)}`);
  lines.push("");
  return lines.join("\n");
}
