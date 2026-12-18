interface ImportMetaEnv {
  /** 連線伺服器位址；'off' 代表這份前端不提供線上對戰。見 src/net/endpoint.ts */
  readonly VITE_WALLGO_WS?: string;
  /** Firebase 網頁設定；公開識別碼，不是密碼。三個都有才會啟用雲端對戰 */
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET?: string;
  readonly VITE_FIREBASE_SENDER_ID?: string;
  /** 指向本機 Firebase 模擬器的主機名稱，例如 localhost */
  readonly VITE_FIREBASE_EMULATOR?: string;
  /** '1' 時啟用同裝置分頁之間的試玩模式，見 src/net/demo-store.ts */
  readonly VITE_WALLGO_DEMO?: string;
  /** vite build 時為 true（開發與測試時沒有） */
  readonly PROD?: boolean;
}

interface ImportMeta {
  readonly env?: ImportMetaEnv;
}
