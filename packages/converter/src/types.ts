export type MarkType = "bold" | "italic" | "strike" | "code" | "link" | "underline";

export interface Mark {
  type: MarkType;
  attrs?: Record<string, unknown>;
}

export interface Node {
  type: string;
  attrs?: Record<string, unknown>;
  content?: Node[];
  text?: string;
  marks?: Mark[];
}

export interface Document {
  schema_version: 1;
  doc: Node;
  asset_ids: string[];
}

export type Severity = "INFO" | "WARNING" | "BLOCKING";

export interface Warning {
  code: string;
  path: string;
  message: string;
  severity: Severity;
}

export interface Violation {
  path: string;
  code: string;
  message: string;
}

export type Source = "JSON" | "MARKDOWN";
export type Target = "JSON" | "MARKDOWN" | "HTML";
export type Profile = "DEFAULT" | "GITHUB_REPOSITORY_VIEW";

export interface ConversionRequest {
  source: Source;
  target: Target;
  document?: Document;
  markdown?: string;
  profile?: Profile;
  asset_paths?: Record<string, string>;
}

export interface ConversionResult {
  target: Target;
  profile: Profile;
  source_hash: string;
  warnings: Warning[];
  blocked: boolean;
  converter_version: string;
  document?: Document;
  content?: string;
  output_hash?: string;
}
