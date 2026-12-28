// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
import { getDomain, getHostname } from 'tldts';

export function siteKeyOf(url: string): string {
  return getDomain(url) ?? getHostname(url) ?? url;
}
