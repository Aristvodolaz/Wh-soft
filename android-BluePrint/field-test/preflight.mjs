// Проверка перед подготовкой полевых заданий: организация пробная, APK и сервер той же версии, что исходный код рядом.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Версии, которые ожидает этот каталог исходного кода. */
export function readSources() {
  const gradle = readFileSync(join(root, 'android-BluePrint/app/build.gradle.kts'), 'utf8');
  const migrations = readdirSync(join(root, 'backend-BluePrint/src/infrastructure/database/migrations'));
  const [time, name] = migrations.filter((f) => /^\d{13}-\w+\.ts$/.test(f)).sort().at(-1).slice(0, -3).split('-');
  return {
    applicationId: /applicationId = "(.+?)"/.exec(gradle)[1],
    versionCode: /versionCode = (\d+)/.exec(gradle)[1],
    versionName: /versionName = "(.+?)"/.exec(gradle)[1],
    release: name + time,
  };
}

export function parseBadging(text) {
  const [, applicationId, versionCode, versionName] = /^package: name='(.*?)' versionCode='(.*?)' versionName='(.*?)'/m.exec(text) ?? [];
  return { applicationId, versionCode, versionName, debug: /^application-debuggable/m.test(text) };
}

export function readApk(path, env = process.env) {
  if (!path || !existsSync(path)) throw new Error('Укажите в FIELD_APK файл приложения, который поставите на терминалы');
  const tool = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  const sdk = env.ANDROID_HOME ? join(env.ANDROID_HOME, 'build-tools') : '';
  const newest = sdk && existsSync(sdk) ? readdirSync(sdk).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).reverse() : [];
  const aapt = env.FIELD_AAPT2 || newest.map((v) => join(sdk, v, tool)).find(existsSync);
  if (!aapt) throw new Error('Версию APK прочитать нечем: укажите ANDROID_HOME (Android SDK) или путь к программе aapt2 в FIELD_AAPT2');
  return {
    ...parseBadging(execFileSync(aapt, ['dump', 'badging', path], { encoding: 'utf8', maxBuffer: 1e8 })),
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
  };
}

// Created by prepare.mjs and by ShiftScenario.kt. Anything else belongs to somebody.
const OWN_WAREHOUSES = [/^FT-[0-9A-Z]{6}\|Полевая проверка /, /^W[0-9A-Z]{8,9}\|Смена /];
const OWN_USERS = /@(field|shift)\.test$/;

/** Причины остановиться. Пустой список — можно готовить. */
export function doubts({ email, sources, apk, release, capabilities, warehouses, users }) {
  const names = (list) => list.slice(0, 5).join(', ') + (list.length > 5 ? ` и ещё ${list.length - 5}` : '');
  const foreign = warehouses.filter((w) => !OWN_WAREHOUSES.some((own) => own.test(`${w.code}|${w.name}`))).map((w) => `${w.name} (${w.code})`);
  const people = users.map((u) => u.email).filter((e) => e.toLowerCase() !== email.toLowerCase() && !OWN_USERS.test(e));
  return [
    foreign.length && `В организации есть чужие склады: ${names(foreign)}. Нужна отдельная пустая организация`,
    people.length && `В организации есть другие учётные записи: ${names(people)}. Нужна отдельная пустая организация`,
    capabilities.operationalProfile !== 'WMS' && `Профиль организации ${capabilities.operationalProfile}, а проверка рассчитана на WMS`,
    capabilities.readOnly !== false && 'Организация открыта только для чтения: задания создать нельзя',
    !capabilities.modules?.includes('LOADING') && 'В организации не включён модуль погрузки',
    apk.applicationId !== sources.applicationId && `В файле APK другое приложение: ${apk.applicationId}`,
    (apk.versionCode !== sources.versionCode || apk.versionName !== sources.versionName) &&
      `Версия APK ${apk.versionName} (${apk.versionCode}), а исходный код — ${sources.versionName} (${sources.versionCode})`,
    release !== sources.release && `Версия сервера ${release ?? 'неизвестна'}, а исходный код — ${sources.release}`,
  ].filter(Boolean);
}
