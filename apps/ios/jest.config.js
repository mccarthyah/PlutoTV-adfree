module.exports = {
  preset: '@react-native/jest-preset',
  // packages/core uses this app's packages, as in metro.config.js.
  modulePaths: ['<rootDir>/node_modules'],
  moduleNameMapper: {
    '^@react-native-async-storage/async-storage$':
      '<rootDir>/node_modules/@react-native-async-storage/async-storage/jest/async-storage-mock.js',
  },
};
