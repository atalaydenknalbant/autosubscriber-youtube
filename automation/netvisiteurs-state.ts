import type { WebDriver, WebElement } from "selenium-webdriver";

export const netvisiteursLoginUrl = "https://www.netvisiteurs.com/en/connexion.html";
export const netvisiteursViewerUrl = "https://www.netvisiteurs.com/member/visio-clic-manual.php";

export interface NetvisiteursSnapshot {
  url: string;
  loginInput: WebElement | null;
  passwordInput: WebElement | null;
  submit: WebElement | null;
  loginEnabled: boolean;
  authenticated: boolean;
  remaining: number | null;
  captchaVisible: boolean;
  captchaSuccess: boolean;
  captchaFailed: boolean;
  taskUrl: string | null;
  receipt: string;
  text: string;
}

export type NetvisiteursState = {
  kind: "login_required" | "dashboard" | "watching" | "slider" | "verified" | "empty" | "pending";
  snapshot: NetvisiteursSnapshot;
};

export function classifyNetvisiteursState(snapshot: NetvisiteursSnapshot): NetvisiteursState {
  const state = (kind: NetvisiteursState["kind"]): NetvisiteursState => ({ kind, snapshot });
  let url: URL;
  try { url = new URL(snapshot.url); } catch { return state("pending"); }
  if (url.origin !== "https://www.netvisiteurs.com") return state("pending");
  if (url.pathname === "/en/connexion.html" || url.pathname === "/fr/connexion.html") {
    return state(snapshot.loginInput && snapshot.passwordInput ? "login_required" : "pending");
  }
  if (!snapshot.authenticated) return state("pending");
  if (url.pathname === "/member/dashboard.php") return state("dashboard");
  if (url.pathname !== "/member/visio-clic-manual.php") return state("pending");
  if (snapshot.remaining !== null && snapshot.remaining > 0) return state("watching");
  if (snapshot.captchaSuccess) return state("verified");
  if (snapshot.remaining === 0 && snapshot.captchaVisible && !snapshot.captchaFailed) return state("slider");
  if (!snapshot.captchaVisible && !snapshot.taskUrl && snapshot.remaining === null &&
    /^\s*(?:No (?:more )?(?:websites|sites|campaigns) (?:are )?(?:available|left)(?: (?:right now|to (?:view|visit|watch)))?|You have (?:visited|viewed) all (?:available )?(?:websites|sites|campaigns)|Aucun (?:site|lien|campagne) (?:disponible|restant))[.!]?\s*$/im.test(snapshot.text)) return state("empty");
  return state("pending");
}

export async function readNetvisiteursState(driver: WebDriver): Promise<NetvisiteursState> {
  await driver.switchTo().defaultContent();
  const snapshot = await driver.executeScript<NetvisiteursSnapshot>(String.raw`
    const visible=node=>Boolean(node && node.getClientRects().length &&
      (!node.checkVisibility || node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
    const form=document.getElementById('signin-form');
    const loginInput=form?.querySelector('#email');
    const passwordInput=form?.querySelector('#password');
    const submit=form?.querySelector('input[type="submit"],button[type="submit"]');
    const timer=document.getElementById('timer');
    const timerText=visible(timer)?timer.textContent.trim():'';
    const root=document.getElementById('captcha');
    const slider=root?.querySelector('.sliderContainer');
    const target=document.getElementById('url-open');
    let taskUrl=null;
    if(target && visible(target)) {
      try { const url=new URL(target.href,location.href);
        if(['https:','http:'].includes(url.protocol) && url.href!==location.href) taskUrl=url.href;
      } catch {}
    }
    const text=document.body?.innerText||'';
    return {url:location.href,loginInput:visible(loginInput)?loginInput:null,
      passwordInput:visible(passwordInput)?passwordInput:null,submit:visible(submit)?submit:null,
      loginEnabled:Boolean(visible(submit)&&!submit.disabled),
      authenticated:Boolean(document.querySelector('a[href="/member/dashboard.php"],a[href="dashboard.php"],a[href="https://www.netvisiteurs.com/member/dashboard.php"]')),
      remaining:/^\d+$/.test(timerText)?Number(timerText):null,
      captchaVisible:visible(root)&&visible(root?.querySelector('canvas.block'))&&visible(root?.querySelector('.slider')),
      captchaSuccess:Boolean(slider?.classList.contains('sliderContainer_success')),
      captchaFailed:Boolean(slider?.classList.contains('sliderContainer_fail')),
      taskUrl,receipt:text.match(/^\s*\+\d+(?:[.,]\d+)?\s+clicks?\s*$/im)?.[0]?.trim()||'',text};
  `);
  return classifyNetvisiteursState(snapshot);
}
