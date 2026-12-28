// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
module.exports = (api) => {
  api.cache(true);
  return { presets: ['babel-preset-expo'] };
};
