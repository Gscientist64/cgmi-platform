package org.cgmi.demo;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.JsPromptResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The CGMI web app in a full-screen window, for trying the demo on a phone. The demo's address changes, so the laptop leaves it on ntfy.sh and the app looks there. It can also be pasted. */
public class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int LOCATION = 2;
    private static final int NOTICES = 3;
    /** The only pages a notice may open. Other apps can start this screen too, so what they pass is checked. */
    private static final Pattern PAGE = Pattern.compile("cgmi(/[a-z-]+)?");
    private static final Pattern ADDRESS = Pattern.compile("(https?://)?([A-Za-z0-9.-]+)(:[0-9]{1,5})?");
    private static final Pattern LEFT = Pattern.compile("\"message\":\"([^\"]*)\"");
    private static final Pattern TRUSTED = Pattern.compile("https://[a-z0-9.-]+\\.(pinggy-free\\.link|lhr\\.life)");
    private static final int LOOK_EVERY = 45000;
    private final Handler clock = new Handler();
    private final Runnable look = new Runnable() {
        @Override
        public void run() { find(false); clock.postDelayed(this, LOOK_EVERY); }
    };
    private boolean pasted;
    private WebView web;
    private View setup;
    private FrameLayout root;
    private View film;
    private WebChromeClient.CustomViewCallback filmDone;
    private TextView message;
    private EditText field;
    private ValueCallback<Uri[]> waitingForFile;
    private GeolocationPermissions.Callback waitingForPlace;
    private String placeFor;
    private JsPromptResult waitingForNotices;
    private String noticesFor;
    private String page = "cgmi";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        PopUps.prepare(this);
        if (state == null) choosePage(getIntent());
        root = new FrameLayout(this);
        web = makeWeb();
        setup = makeSetup();
        root.addView(web);
        root.addView(setup);
        setContentView(root);
        ask("Looking for the demo...");
        find(true);
    }

    /** A tapped notice says which page to open. */
    private boolean choosePage(Intent from) {
        String link = from == null ? null : from.getStringExtra("link");
        if (link == null || !PAGE.matcher(link).matches()) return false;
        page = link;
        return true;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (choosePage(intent) && web.getVisibility() == View.VISIBLE) open(saved());
    }

    private String saved() { return getPreferences(MODE_PRIVATE).getString("address", ""); }

    /** Only the server's address is kept. https is required, except for localhost, which goes through the USB cable. */
    static String clean(String typed) {
        Matcher m = ADDRESS.matcher(typed.trim());
        int from = Math.max(0, typed.trim().indexOf("http"));
        if (!m.find(from)) return null;
        String host = m.group(2).toLowerCase(), port = m.group(3) == null ? "" : m.group(3);
        if (host.equals("localhost")) return "http://localhost" + port;
        return host.contains(".") && !"http://".equals(m.group(1)) ? "https://" + host + port : null;
    }

    private void use(String address) {
        getPreferences(MODE_PRIVATE).edit().putString("address", address).apply();
        field.setText("");
        open(address);
    }

    /** The newest notice left by the laptop: an address, "closed", or null when there is none. */
    static String newest(String notices) {
        Matcher m = LEFT.matcher(notices);
        String last = null;
        while (m.find()) last = m.group(1);
        return last == null || last.equals("closed") || TRUSTED.matcher(last).matches() ? last : null;
    }

    /** Looks for the current address. Says what happened only when the person is waiting for it. */
    private void find(final boolean waiting) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                String found = null;
                boolean reached = false;
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL("https://ntfy.sh/" + getString(R.string.topic) + "/json?poll=1&since=12h").openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(15000);
                    try {
                        InputStream in = c.getInputStream();
                        ByteArrayOutputStream all = new ByteArrayOutputStream();
                        byte[] part = new byte[4096];
                        for (int n; (n = in.read(part)) > 0 && all.size() < 200000;) all.write(part, 0, n);
                        found = newest(all.toString("UTF-8"));
                        reached = true;
                    } finally {
                        c.disconnect();
                    }
                } catch (Exception e) { /* no connection: said below */ }
                final String address = found;
                final boolean online = reached;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() { found(address, online, waiting); }
                });
            }
        }).start();
    }

    private void found(String address, boolean online, boolean waiting) {
        if (isDestroyed()) return;
        boolean showing = web.getVisibility() == View.VISIBLE;
        if (address != null && !address.equals("closed")) {
            // A page that is already open changes only when the laptop has a new link, never over an address typed by hand.
            if (waiting || (!pasted && !(showing && address.equals(saved())) && !(field.hasFocus() && field.getText().length() > 0))) { pasted = false; use(address); }
        } else if (waiting) {
            ask(online ? "The demo is not running. Start CGMI Demo on the laptop, then tap Find the demo." : "No internet connection. Check it, then tap Find the demo.");
        }
    }

    private void open(String address) {
        setup.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        // Pinggy shows a caution page to browsers and offers this header to skip it.
        web.loadUrl(address + "/admin/" + page, Collections.singletonMap("X-Pinggy-No-Screen", "1"));
        page = "cgmi";
    }

    private void ask(String why) {
        closeFilm();
        message.setText(why);
        web.setVisibility(View.GONE);
        setup.setVisibility(View.VISIBLE);
    }

    private WebView makeWeb() {
        WebView w = new WebView(this);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        // Pinggy answers anything that looks like a browser with its caution page, even in place of the app's own files.
        // A name of our own on every request gets the real files.
        s.setUserAgentString("CGMI-Demo-App/5 Android");
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri to = Uri.parse(url);
                if ((to.getScheme() + "://" + to.getAuthority()).equals(saved())) return false;
                outside(to);
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) ask("Could not reach the demo. Check the connection, and that CGMI Demo is running on the laptop. Then tap Find the demo.");
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse answer) {
                if (request.isForMainFrame() && answer.getStatusCode() >= 400) ask("This link has ended. The laptop is getting a new one. Tap Find the demo in a minute.");
            }
        });
        w.setWebChromeClient(new WebChromeClient() {
            /** "Near me" was tapped. Only the demo itself may ask, and Android asks the person. */
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (!origin.replaceAll("/$", "").equals(saved())) { callback.invoke(origin, false, false); return; }
                if (mayLocate()) { callback.invoke(origin, true, false); return; }
                waitingForPlace = callback;
                placeFor = origin;
                requestPermissions(new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }, LOCATION);
            }

            /** How the page talks to the app about notices: a question that starts with cgmi-app, from the demo itself. All others behave as usual. */
            @Override
            public boolean onJsPrompt(WebView view, String url, String question, String who, JsPromptResult answer) {
                Uri from = Uri.parse(url);
                if (!question.startsWith("cgmi-app:") || !(from.getScheme() + "://" + from.getAuthority()).equals(saved())) return false;
                String person = who == null ? "" : who;
                if (question.equals("cgmi-app:notices-state")) answer.confirm(noticesState(person));
                else if (question.equals("cgmi-app:notices-on")) turnOnNotices(person, answer);
                else if (question.equals("cgmi-app:notices-off")) answer.confirm(turnOffNotices());
                else answer.cancel();
                return true;
            }

            /** The full-screen button on a sermon video. */
            @Override
            public void onShowCustomView(View view, CustomViewCallback done) {
                if (film != null) { done.onCustomViewHidden(); return; }
                film = view;
                filmDone = done;
                film.setBackgroundColor(Color.BLACK);
                root.addView(film, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }

            @Override
            public void onHideCustomView() { closeFilm(); }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (waitingForFile != null) waitingForFile.onReceiveValue(null);
                waitingForFile = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try {
                    startActivityForResult(pick, PICK_FILE);
                    return true;
                } catch (ActivityNotFoundException e) {
                    waitingForFile = null;
                    return false;
                }
            }
        });
        w.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String agent, String disposition, String type, long length) { say("Downloads do not work in this test app. Use a computer."); }
        });
        return w;
    }

    private void closeFilm() {
        if (film == null) return;
        root.removeView(film);
        film = null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        WebChromeClient.CustomViewCallback done = filmDone;
        filmDone = null;
        done.onCustomViewHidden();
    }

    private boolean mayNotify() { return getSystemService(NotificationManager.class).areNotificationsEnabled(); }

    /** "on" only for the person who turned it on: a shared phone asks the next one again. */
    private String noticesState(String person) {
        if (mayNotify()) return !person.isEmpty() && person.equals(PopUps.kept(this).getString("person", "")) ? "on" : "off";
        // Before the first question, and after one refusal, Android still lets us ask. Then only the phone's settings help.
        boolean canAsk = Build.VERSION.SDK_INT >= 33 && (!getPreferences(MODE_PRIVATE).getBoolean("askedNotices", false) || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS));
        return canAsk ? "off" : "blocked";
    }

    private void turnOnNotices(String person, JsPromptResult answer) {
        if (person.isEmpty()) { answer.cancel(); return; }
        if (waitingForNotices != null) waitingForNotices.cancel();
        waitingForNotices = answer;
        noticesFor = person;
        if (mayNotify()) { register(); return; }
        if (Build.VERSION.SDK_INT < 33) { answerNotices(null); return; }
        getPreferences(MODE_PRIVATE).edit().putBoolean("askedNotices", true).apply();
        requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, NOTICES);
    }

    /** Gets this phone's token from Firebase. The page then gives it to our server. */
    private void register() {
        final JsPromptResult mine = waitingForNotices;
        clock.postDelayed(new Runnable() {
            @Override
            public void run() { if (waitingForNotices == mine) answerNotices(null); }
        }, 20000);
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(this, task -> { if (waitingForNotices == mine) answerNotices(task.isSuccessful() ? task.getResult() : null); });
    }

    private void answerNotices(String token) {
        JsPromptResult answer = waitingForNotices;
        waitingForNotices = null;
        if (answer == null) return;
        if (token == null) { answer.cancel(); return; }
        PopUps.kept(this).edit().putString("person", noticesFor).putString("token", token).apply();
        answer.confirm(token);
    }

    private String turnOffNotices() {
        String token = PopUps.kept(this).getString("token", "");
        PopUps.kept(this).edit().clear().apply();
        FirebaseMessaging.getInstance().setAutoInitEnabled(false);
        FirebaseMessaging.getInstance().deleteToken();
        return token;
    }

    /** Approximate is enough to go on: the page then says that distances are rough. */
    private boolean mayLocate() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] answers) {
        if (request == NOTICES && waitingForNotices != null) { if (mayNotify()) register(); else answerNotices(null); return; }
        if (request != LOCATION || waitingForPlace == null) return;
        waitingForPlace.invoke(placeFor, mayLocate(), false);
        waitingForPlace = null;
    }

    private void outside(Uri to) {
        String scheme = String.valueOf(to.getScheme());
        if (!scheme.equals("https") && !scheme.equals("tel") && !scheme.equals("mailto")) return;
        try {
            startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, to));
        } catch (ActivityNotFoundException e) {
            say("This phone has no app to open that.");
        }
    }

    private View makeSetup() {
        int pad = dp(24);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(pad, dp(56), pad, pad);
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.mipmap.icon);
        box.addView(icon, new LinearLayout.LayoutParams(dp(96), dp(96)));
        TextView title = new TextView(this);
        title.setText("CGMI Demo");
        title.setTextSize(26);
        title.setTextColor(Color.rgb(7, 64, 42));
        title.setPadding(0, dp(16), 0, dp(8));
        box.addView(title);
        message = new TextView(this);
        message.setTextSize(16);
        message.setGravity(Gravity.CENTER);
        message.setPadding(0, 0, 0, dp(16));
        box.addView(message);
        box.addView(button("Find the demo", new View.OnClickListener() {
            @Override
            public void onClick(View v) { message.setText("Looking for the demo..."); find(true); }
        }), wide(dp(64)));
        TextView or = new TextView(this);
        or.setText("Or paste an address:");
        or.setPadding(0, dp(32), 0, 0);
        box.addView(or);
        field = new EditText(this);
        field.setHint("https://...");
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        box.addView(field, wide(dp(56)));
        box.addView(button("Paste", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClipData copied = ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).getPrimaryClip();
                if (copied != null && copied.getItemCount() > 0) field.setText(copied.getItemAt(0).coerceToText(MainActivity.this).toString().trim());
            }
        }), wide(dp(56)));
        box.addView(button("Open", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String address = clean(field.getText().toString());
                if (address == null) { message.setText("That is not a demo address. It starts with https://"); return; }
                pasted = true;
                use(address);
            }
        }), wide(dp(56)));
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.WHITE);
        scroll.addView(box);
        return scroll;
    }

    private Button button(String label, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(18);
        b.setOnClickListener(action);
        return b;
    }

    private LinearLayout.LayoutParams wide(int height) { return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height); }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private void say(String words) { Toast.makeText(this, words, Toast.LENGTH_LONG).show(); }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK_FILE || waitingForFile == null) return;
        waitingForFile.onReceiveValue(result == RESULT_OK && data != null && data.getData() != null ? new Uri[] { data.getData() } : null);
        waitingForFile = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        clock.postDelayed(look, LOOK_EVERY);
    }

    @Override
    protected void onPause() {
        super.onPause();
        clock.removeCallbacks(look);
        CookieManager.getInstance().flush();
    }

    @Override
    public void onBackPressed() {
        if (film != null) { closeFilm(); return; }
        if (web.getVisibility() == View.VISIBLE && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
