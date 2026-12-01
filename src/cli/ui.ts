/**
 * Compatibility shim.
 *
 * The UI implementation now lives in `src/ui/`. Commands and core modules can
 * keep importing `../cli/ui` during the migration.
 */

export * from '../ui';
