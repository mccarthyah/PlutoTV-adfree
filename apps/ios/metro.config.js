const path = require('path');
const {
  getDefaultConfig,
  mergeConfig,
} = require('@react-native/metro-config');

const projectRoot = __dirname;
const repositoryRoot = path.resolve(projectRoot, '../..');
const nodeModules = path.join(projectRoot, 'node_modules');

module.exports = mergeConfig(
  getDefaultConfig(projectRoot),
  {
    watchFolders: [
      path.join(repositoryRoot, 'packages'),
    ],
    resolver: {
      nodeModulesPaths: [nodeModules],
      disableHierarchicalLookup: true,
    },
  },
);
