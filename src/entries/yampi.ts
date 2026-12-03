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
 *
 * Also carries the affiliate's coupon to the checkout. The storefront rebuilds
 * the checkout URL with only `store_token` and `cart_token`, so the plugin
 * catches that navigation and replays it with `promocode`, which the checkout
 * applies on its own (with or without "skip cart"). Anything unexpected lets
 * the original navigation through: the cart token still attributes the sale.
 */
import { FALLBACK_API_URL } from '../core/constants';
import { postJSON } from '../core/http';
import { error } from '../core/log';

const REPORTED_KEY = 'afileasy_yampi_reported';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Re-checks after interactions that may create or replace the cart. */
const RECHECK_DELAY = 1500;

const CHECKOUT_PARAMS = ['store_token', 'cart_token'] as const;

const COUPON_PARAM = 'promocode';

interface YampiStorefront {
  Yampi?: { cart_token?: unknown };
}

/** The slice of the Navigation API the plugin relies on. */
interface NavigateEventLike {
  readonly cancelable: boolean;
  readonly destination: { readonly url: string };
  preventDefault(): void;
}

interface NavigationLike {
  addEventListener(type: 'navigate', listener: (event: NavigateEventLike) => void): void;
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

function coupon(): string | null {
  const api = window.Afileasy;
  const code = api && typeof api.getCoupon === 'function' ? api.getCoupon() : null;
  return code && code.trim() ? code.trim() : null;
}

/**
 * The checkout URL with the affiliate's coupon, or null when the navigation is
 * not the storefront's jump to the checkout, already names a coupon, or there
 * is no coupon to apply.
 */
function checkoutUrlWithCoupon(url: string): string | null {
  const code = coupon();
  if (!code) {
    return null;
  }

  let destination: URL;
  try {
    destination = new URL(url, location.href);
  } catch {
    return null;
  }

  const params = destination.searchParams;
  if (!CHECKOUT_PARAMS.every((name) => params.has(name)) || params.has(COUPON_PARAM)) {
    return null;
  }

  params.set(COUPON_PARAM, code);
  return destination.toString();
}

function applyCouponOnCheckout(event: NavigateEventLike): void {
  try {
    if (!event.cancelable) {
      return;
    }

    const url = checkoutUrlWithCoupon(event.destination.url);
    if (!url) {
      return;
    }

    event.preventDefault();
    window.location.assign(url);
  } catch (err) {
    error('Failed to carry the coupon to the Yampi checkout:', err);
  }
}

function watchCheckoutNavigation(): void {
  const navigation = (window as unknown as { navigation?: NavigationLike }).navigation;
  if (navigation && typeof navigation.addEventListener === 'function') {
    navigation.addEventListener('navigate', applyCouponOnCheckout);
  }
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
watchCheckoutNavigation();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', report);
} else {
  report();
}
