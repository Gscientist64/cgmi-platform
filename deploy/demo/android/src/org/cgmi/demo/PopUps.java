package org.cgmi.demo;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.app.Notification;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/** Church notices from Firebase. While the app is closed, Android shows them by itself. */
public class PopUps extends FirebaseMessagingService {
    static final String CHANNEL = "church";

    /** Who turned pop-ups on, and this phone's Firebase token. Both empty when off. */
    static SharedPreferences kept(Context c) { return c.getSharedPreferences("popups", MODE_PRIVATE); }

    /** High importance drops the notice onto the screen. The person can change that in the phone's settings. */
    static void prepare(Context c) {
        c.getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL, "Church notices", NotificationManager.IMPORTANCE_HIGH));
    }

    /** The app is open, so Android leaves showing it to us. */
    @Override
    public void onMessageReceived(RemoteMessage m) {
        RemoteMessage.Notification n = m.getNotification();
        if (n == null) return;
        prepare(this);
        Intent open = new Intent(this, MainActivity.class).putExtra("link", m.getData().get("link")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        int id = (int) (System.currentTimeMillis() % Integer.MAX_VALUE);
        PendingIntent tap = PendingIntent.getActivity(this, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
        getSystemService(NotificationManager.class).notify(id, new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.notice).setColor(0xFF0B7A3B).setContentTitle(n.getTitle()).setContentText(n.getBody())
            .setStyle(new Notification.BigTextStyle().bigText(n.getBody())).setContentIntent(tap).setAutoCancel(true).build());
    }

    /** Firebase sometimes gives a phone a new token. The server knows only the old one, so the app offers to turn pop-ups on again. */
    @Override
    public void onNewToken(String token) {
        String old = kept(this).getString("token", "");
        if (!old.isEmpty() && !old.equals(token)) kept(this).edit().clear().apply();
    }
}
