/**
 * Afileasy — Yampi plugin.
 *
 * Ties the shopper's open Yampi cart to the affiliate click, so the order can
 * be attributed without a coupon. The storefront exposes the cart as
 * `window.Yampi.cart_token`, and the order Yampi creates from that cart carries
 * the same `cart_token` in its webhook. The checkout runs on another domain and
 * drops extra query parameters, so the token is the only thing that crosses.
 *
 * Reports `{ public_key, cart_token, event_link_id }` to `/yampi/attribute`
 * whenever the pair changes, and only after the core script exposes a
 * referral. Installed by the Afileasy app on connection, after the core script.
 */
import { FALLBACK_API_URL } from '../core/constants';
import { postJSON } from '../core/http';
import { error } from '../core/log';

const REPORTED_KEY = 'afileasy_yampi_reported';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Re-checks after interactions that may create or replace the cart. */
const RECHECK_DELAY = 1500;

interface YampiStorefront {
  Yampi?: { cart_token?: unknown };
}

interface AttributePayload {
  public_key: string;
  cart_token: string;
  event_link_id: string;
}

let inFlight: string | null = null;

function installScript(): HTMLScriptElement | null {
  return document.querySelector<HTMLScriptElement>('script[data-afileasy]');
}

function apiUrl(script: HTMLScriptElement): string {
  const override = script.getAttribute('data-api-url');
  return override && override.trim() ? override.trim().replace(/\/+$/, '') : FALLBACK_API_URL;
}

function cartToken(): string | null {
  const token = (window as unknown as YampiStorefront).Yampi?.cart_token;
  return typeof token === 'string' && UUID_PATTERN.test(token) ? token : null;
}

function referral(): string | null {
  const api = window.Afileasy;
  return api && typeof api.getReferral === 'function' ? api.getReferral() : null;
}

function readReported(): string | null {
  try {
    return localStorage.getItem(REPORTED_KEY);
  } catch {
    return null;
  }
}

function writeReported(value: string): void {
  try {
    localStorage.setItem(REPORTED_KEY, value);
  } catch {
    return;
  }
}

function report(): void {
  const script = installScript();
  const publicKey = script && script.getAttribute('data-afileasy');
  const eventLinkId = referral();
  const token = cartToken();

  if (!script || !publicKey || !eventLinkId || !token) {
    return;
  }

  const pair = token + ':' + eventLinkId;
  if (pair === readReported() || pair === inFlight) {
    return;
  }

  inFlight = pair;
  const payload: AttributePayload = {
    public_key: publicKey.trim(),
    cart_token: token,
    event_link_id: eventLinkId,
  };

  postJSON(apiUrl(script) + '/yampi/attribute', payload, { keepalive: true })
    .then(() => writeReported(pair))
    .catch((err) => error('Failed to tie the Yampi cart to the referral:', err))
    .then(() => {
      inFlight = null;
    });
}

function scheduleReport(): void {
  setTimeout(report, RECHECK_DELAY);
}

document.addEventListener('afileasy:ready', report);
document.addEventListener('click', scheduleReport, true);
window.addEventListener('pageshow', report);

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', report);
} else {
  report();
}
