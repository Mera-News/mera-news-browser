# Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
Pod::Spec.new do |s|
  s.name           = 'MeraBrowser'
  s.version        = '0.1.0'
  s.summary        = 'In-app browser view with per-site data containers'
  s.description    = 'Expo module wrapping WKWebView with isolated site containers, document-start scripts and popups.'
  s.license        = { :type => 'AGPL-3.0-only' }
  s.author         = 'Mera Labs B.V.'
  s.homepage       = 'https://mera.news'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
