import type { Plugin } from 'vite';

const viaUi = [
  'react',
  'react-dom',
  'react-dom/client',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
];

/**
 * Only `@dvizh/ui` depends on React (ARCHITECTURE.md section 5.1 rule 4), so React is not
 * resolvable from an app. `@vitejs/plugin-react` pre-bundles it by bare name; this plugin
 * redirects that to resolution through `ui` so that Vite finds a single copy without warnings.
 */
export function resolveReactThroughUi(): Plugin {
  return {
    name: 'dvizh:resolve-react-through-ui',
    enforce: 'post',
    configEnvironment(name, config) {
      if (name !== 'client') return;
      const include = (config.optimizeDeps?.include ?? []).filter(
        (entry) => !/^react(-dom)?(\/|$)/.test(entry),
      );
      config.optimizeDeps = {
        ...config.optimizeDeps,
        include: [...include, ...viaUi.map((id) => `@dvizh/ui > ${id}`)],
      };
    },
  };
}
