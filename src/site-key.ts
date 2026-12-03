// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { getDomain, getHostname } from 'tldts';

export function siteKeyOf(url: string): string {
  return getDomain(url) ?? getHostname(url) ?? url;
}
