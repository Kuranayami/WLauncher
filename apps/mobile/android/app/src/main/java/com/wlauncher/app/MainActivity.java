package com.wlauncher.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.widget.FrameLayout;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {
    private static final int MEDIA_PERMISSION_REQ = 4001;
    private static final int DARK_CINEMA_BG = Color.parseColor("#0A0A0B");
    private boolean isImmersiveLandscape = false;
    private View customFullscreenView = null;
    private WebChromeClient.CustomViewCallback customViewCallback = null;
    private FrameLayout fullscreenContainer = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        getWindow().setStatusBarColor(DARK_CINEMA_BG);
        getWindow().setNavigationBarColor(DARK_CINEMA_BG);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);

        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            rootView.setBackgroundColor(DARK_CINEMA_BG);
            ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                if (isImmersiveLandscape || customFullscreenView != null) {
                    v.setPadding(0, 0, 0, ime.bottom);
                } else {
                    Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                    );
                    v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
                }
                return WindowInsetsCompat.CONSUMED;
            });
        }

        applySystemBarMode(getResources().getConfiguration().orientation);

        // Exit HTML5 fullscreen cleanly when pressing Android back button
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (customFullscreenView != null) {
                    exitCustomFullscreen();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });

        // Allow synced video playback without blocking autoplay gesture prompts,
        // allow content:// photo picker URIs for profile avatar selection,
        // and enable real HTML5 Fullscreen video overlay inside WebView
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebSettings settings = this.bridge.getWebView().getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setAllowContentAccess(true);

            this.bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onShowCustomView(View view, CustomViewCallback callback) {
                    if (customFullscreenView != null) {
                        callback.onCustomViewHidden();
                        return;
                    }
                    customFullscreenView = view;
                    customViewCallback = callback;

                    FrameLayout container = new FrameLayout(MainActivity.this);
                    container.setBackgroundColor(Color.BLACK);
                    container.addView(
                        view,
                        new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    );
                    fullscreenContainer = container;

                    ViewGroup decor = (ViewGroup) getWindow().getDecorView();
                    decor.addView(
                        container,
                        new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    );
                    applySystemBarMode(getResources().getConfiguration().orientation);
                }

                @Override
                public void onHideCustomView() {
                    exitCustomFullscreen();
                }
            });
        }

        // Request Camera & Microphone permissions smoothly for WebRTC calls & QR scanning
        String[] needed = new String[] {
            Manifest.permission.CAMERA,
            Manifest.permission.RECORD_AUDIO
        };
        boolean missing = false;
        for (String perm : needed) {
            if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                missing = true;
                break;
            }
        }
        if (missing) {
            ActivityCompat.requestPermissions(this, needed, MEDIA_PERMISSION_REQ);
        }
    }

    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applySystemBarMode(newConfig.orientation);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applySystemBarMode(getResources().getConfiguration().orientation);
        }
    }

    private void exitCustomFullscreen() {
        if (fullscreenContainer != null) {
            ViewGroup decor = (ViewGroup) getWindow().getDecorView();
            decor.removeView(fullscreenContainer);
            fullscreenContainer = null;
        }
        customFullscreenView = null;
        if (customViewCallback != null) {
            WebChromeClient.CustomViewCallback cb = customViewCallback;
            customViewCallback = null;
            try {
                cb.onCustomViewHidden();
            } catch (Exception ignored) {
            }
        }
        applySystemBarMode(getResources().getConfiguration().orientation);
    }

    private void applySystemBarMode(int orientation) {
        isImmersiveLandscape = (orientation == Configuration.ORIENTATION_LANDSCAPE);
        boolean hideBars = isImmersiveLandscape || customFullscreenView != null;
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());

        // Keep edge-to-edge enabled consistently so system bar + IME keyboard insets always work cleanly
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);

        if (hideBars) {
            // True edge-to-edge immersive theater mode in landscape or HTML5 fullscreen
            if (controller != null) {
                controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
                controller.hide(WindowInsetsCompat.Type.systemBars());
            }
        } else {
            // Portrait mode: keep dark system bars cleanly outside the UI with exact insets
            if (controller != null) {
                controller.show(WindowInsetsCompat.Type.systemBars());
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
        }

        View rootView = findViewById(android.R.id.content);
        if (rootView != null) {
            ViewCompat.requestApplyInsets(rootView);
        }
    }
}
