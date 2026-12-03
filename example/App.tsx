// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { useMemo, useRef, useState } from 'react';
import { Button, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import {
  BrowserView, capabilities, siteKeyOf, sweep, wipeAll, wipeSite,
  type BrowserViewHandle, type CookieMode, type TranslationOptions, type TranslationState,
} from 'mera-news-browser';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A fake translator: it only shows the wiring, the text just turns upper case.
// Two fake targets show the switch: 'up' turns text upper case, 'rev' reverses the words.
const fakeTranslation: Omit<TranslationOptions, 'enabled' | 'target'> = {
  resolveSource: async (page) => page.declaredLanguage ?? 'de',
  translate: async (texts, _source, target) => {
    await wait(300);
    return texts.map((t) => (target === 'up' ? t.toUpperCase() : t.split(' ').reverse().join(' ')));
  },
};

function Picker<T extends string>({ value, options, onPick }: { value: T; options: T[]; onPick: (v: T) => void }) {
  return (
    <View style={{ flexDirection: 'row' }}>
      {options.map((o) => <Button key={o} title={o === value ? `[${o}]` : o} onPress={() => onPick(o)} />)}
    </View>
  );
}

export default function App() {
  const ref = useRef<BrowserViewHandle>(null);
  const [field, setField] = useState('https://www.theguardian.com');
  const [url, setUrl] = useState(field);
  const [ephemeral, setEphemeral] = useState(false);
  const [consent, setConsent] = useState<CookieMode>('off');
  const [translate, setTranslate] = useState(false);
  const [target, setTarget] = useState<'up' | 'rev'>('up');
  const [state, setState] = useState<TranslationState>('off');
  const [info, setInfo] = useState('');
  const [log, setLog] = useState('');

  const site = siteKeyOf(url);
  // The view reads these once at mount, so a new key remounts it.
  const key = `${url}|${ephemeral}|${consent}`;
  const translation = useMemo(() => ({ ...fakeTranslation, target, enabled: translate }), [translate, target]);

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <View style={{ padding: 8 }}>
        <TextInput
          value={field}
          onChangeText={setField}
          onSubmitEditing={() => setUrl(field)}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          style={{ borderWidth: 1, padding: 6 }}
        />
        <Picker value={ephemeral ? 'ephemeral' : 'site'} options={['site', 'ephemeral']} onPick={(v) => setEphemeral(v === 'ephemeral')} />
        <Picker value={consent} options={['off', 'reject', 'accept']} onPick={setConsent} />
        <Button
          title={`Translation: ${translate ? 'on' : 'off'} (${state}) ${info}`}
          onPress={() => { setTranslate(!translate); }}
        />
        <Picker value={target} options={['up', 'rev']} onPick={setTarget} />
        <Text>{JSON.stringify(capabilities())}</Text>
        <View style={{ flexDirection: 'row' }}>
          <Button title="Sweep" onPress={async () => setLog(`sweep ${JSON.stringify(await sweep([]))}`)} />
          <Button title="Wipe this site" onPress={async () => setLog(`wipe ${site}: ${JSON.stringify(await wipeSite(site))}`)} />
          <Button title="Wipe all" onPress={async () => { await wipeAll(); setLog('wiped all'); }} />
        </View>
        <ScrollView style={{ maxHeight: 40 }}><Text>{log}</Text></ScrollView>
      </View>
      <View style={{ flex: 1 }}>
      <BrowserView
        key={key}
        ref={ref}
        initialUrl={url}
        container={ephemeral ? { kind: 'ephemeral' } : { kind: 'site', key: site }}
        consent={consent}
        translation={translation}
        onConsent={(e) => setLog(`consent ${e.action} ${e.cmp} ${e.result}`)}
        onTranslationState={(s) => { setState(s.state); setInfo(`${s.source ?? '?'} -> ${s.target}`); }}
        onExternalUrl={(e) => setLog(`external ${e.url}`)}
        onPopupBlocked={(e) => setLog(`popup blocked ${e.url}`)}
        onLoadError={(e) => setLog(`load error ${e.code} ${e.description}`)}
      />
      </View>
    </SafeAreaView>
  );
}
