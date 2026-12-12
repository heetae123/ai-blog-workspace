/** Must equal package.json "version" (checked by tests). A change in output is a minor bump or more. */
export const CONVERTER_SEMVER = "1.0.0";
export const SCHEMA_VERSION = 1;
export const CONVERTER_VERSION = `${CONVERTER_SEMVER}+schema.${SCHEMA_VERSION}`;
