// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { DENY_PERMISSIONS_SCRIPT } from './injected/generated';

// WebViews cannot add a Sec-GPC header to subresources, so the signal is the page-visible property only.
const GPC_LINE = "\n;Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:function(){return true;},configurable:true,enumerable:false});";

// null when neither part applies, so native installs nothing.
export const buildDenyScript = (globalPrivacyControl?: boolean, permissions = true): string | null => {
  const s = (permissions ? DENY_PERMISSIONS_SCRIPT : '') + (globalPrivacyControl === true ? GPC_LINE : '');
  return s || null;
};
