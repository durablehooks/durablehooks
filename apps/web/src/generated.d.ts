/**
 * What the build generates and the source imports: see
 * `site/DocsManifest.ts`. Declared `unknown`, so that the code which reads
 * it decodes it, and so that a checkout typechecks before its first build.
 */
declare module "*/generated/docs-manifest.json" {
  const encoded: unknown;
  export default encoded;
}
