// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);

// The package is linked from the parent folder. Watch its sources but resolve react and
// react-native from this app only, so there is one copy of each.
config.watchFolders = [root];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
config.resolver.blockList = [new RegExp(`${root}/node_modules/(react|react-native)/.*`)];

module.exports = config;
