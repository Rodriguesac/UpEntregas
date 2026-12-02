package com.rodriguesacai.entregador;

import android.app.Service;
import android.Manifest;
import android.content.pm.PackageManager;
import android.location.Location;
import android.os.SystemClock;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import com.google.firebase.firestore.ListenerRegistration;

public class OnlineService extends Service {
    private ListenerRegistration rideListener;
    private ListenerRegistration routeListener;
    private final DriverRepository repo = new DriverRepository();
    private String driverId = "";
    private UpDocument rideOffer;
    private UpDocument routeOffer;
    private String notifiedKey = "";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int lastBatteryLevel = -100;
    private boolean lastCharging = false;
    private boolean telemetrySent = false;
    private final SupabaseDriverApi idleApi = new SupabaseDriverApi();
    private FusedLocationProviderClient gps;
    private LocationCallback gpsCallback;
    private Location lastSentLocation;
    private long lastSentTime = 0L;
    private long lastAttempt = 0L;
    private boolean gpsSending = false;
    private boolean gpsForeground = false;

    private boolean canTrack() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private int foregroundType() {
        int type = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0;
        if (gpsForeground && Build.VERSION.SDK_INT >= 29) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
        return type;
    }

    private void startIdleGps() {
        if (gpsCallback != null || !gpsForeground || !canTrack()) return;
        gps = LocationServices.getFusedLocationProviderClient(this);
        gpsCallback = new LocationCallback() {
            @Override public void onLocationResult(LocationResult result) {
                Location point = result.getLastLocation();
                if (point == null || !point.hasAccuracy() || point.getAccuracy() > 75f) return;
                long now = SystemClock.elapsedRealtime();
                if (now - point.getElapsedRealtimeNanos() / 1000000L > 30000L) return;
                if (gpsSending || (lastAttempt != 0L && now - lastAttempt < 30000L)) return;
                boolean first = lastSentLocation == null;
                boolean moved = !first && point.distanceTo(lastSentLocation) >= 100f;
                boolean heartbeat = !first && now - lastSentTime >= 300000L;
                if (!first && !moved && !heartbeat) return;
                gpsSending = true;
                lastAttempt = now;
                idleApi.idleLocation(point.getLatitude(), point.getLongitude(), point.getAccuracy())
                    .addOnSuccessListener(unused -> {
                        lastSentLocation = new Location(point);
                        lastSentTime = now;
                        gpsSending = false;
                    }).addOnFailureListener(e -> gpsSending = false);
            }
        };
        LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, 30000L)
            .setMinUpdateIntervalMillis(15000L).setMaxUpdateAgeMillis(0L).build();
        try {
            gps.requestLocationUpdates(request, gpsCallback, getMainLooper());
        } catch (SecurityException e) {
            gpsCallback = null;
        }
    }
    private final Runnable telemetry = new Runnable() {
        @Override public void run() {
            publishTelemetry();
            handler.postDelayed(this, 600_000L);
        }
    };

    public static void start(Context c) {
        Intent i = new Intent(c, OnlineService.class);
        ContextCompat.startForegroundService(c, i);
    }

    public static void stop(Context c) {
        c.stopService(new Intent(c, OnlineService.class));
    }

    @Override public void onCreate() {
        super.onCreate();
        NotificationHelper.createChannels(this);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        driverId = Session.getDriverId(this);
        if (driverId.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }

        gpsForeground = canTrack();
        try {
            ServiceCompat.startForeground(this, NotificationHelper.ONLINE_ID,
                    NotificationHelper.onlineNotification(this, "Aguardando novas corridas e rotas"), foregroundType());
        } catch (SecurityException e) {
            gpsForeground = false;
            ServiceCompat.startForeground(this, NotificationHelper.ONLINE_ID,
                    NotificationHelper.onlineNotification(this, "ONLINE • GPS indisponível"), foregroundType());
        }
        startIdleGps();
        attachListeners();
        handler.removeCallbacks(telemetry);
        handler.post(telemetry);
        return START_STICKY;
    }

    private void attachListeners() {
        if (rideListener != null) rideListener.remove();
        if (routeListener != null) routeListener.remove();

        rideListener = repo.listenDirectedRides(driverId, new DriverRepository.RideCallback() {
            @Override public void onRide(UpDocument d) {
                // O endpoint também devolve a missão já aceita para recuperação
                // de sessão; o serviço ONLINE só deve alertar ofertas pendentes.
                rideOffer = d != null && Boolean.TRUE.equals(d.getBoolean("ofertaAtiva")) ? d : null;
                refreshOffer();
            }
            @Override public void onError(Exception e) { showReconnect(); }
        });

        routeListener = repo.listenDirectedRoutes(driverId, new DriverRepository.RideCallback() {
            @Override public void onRide(UpDocument d) {
                routeOffer = d;
                refreshOffer();
            }
            @Override public void onError(Exception e) { showReconnect(); }
        });
    }

    private void refreshOffer() {
        UpDocument best = chooseOffer();
        if (best == null) {
            if (!notifiedKey.isEmpty()) {
                String[] p = notifiedKey.split(":", 3);
                if (p.length >= 2) NotificationHelper.cancelMission(this, p[1], p[0]);
            }
            notifiedKey = "";
            OfferAlertPlayer.stop();
            return;
        }

        boolean route = DriverRepository.isMultiRoute(best);
        String type = route ? "rotas_entrega" : "rides";
        String id = best.getId();
        int count = route ? Math.max(DriverRepository.routeOrderIds(best).size(), DriverRepository.routeStops(best).size()) : 1;
        String key = type + ":" + id + ":" + count;
        OfferAlertPlayer.start(this, type + ":" + id);
        if (key.equals(notifiedKey)) return;
        if (!notifiedKey.isEmpty()) {
            String[] p = notifiedKey.split(":", 3);
            if (p.length >= 2) NotificationHelper.cancelMission(this, p[1], p[0]);
        }
        notifiedKey = key;

        // Se o UP já está visível, a própria MainActivity abre a tela de oferta.
        // A notificação de alta prioridade é reservada para quando o app está em segundo plano.
        if (!UPApp.isAppVisible()) {
            if (route) {
                NotificationHelper.notifyNewRoute(this, id, count, "Abra o UP Entregas para responder.");
            } else {
                String pedido = DriverRepository.first(best, "codigoPedido", "numeroPedido", "orderId", "pedidoId");
                NotificationHelper.notifyNewRide(this, id, pedido, "Abra o UP Entregas para responder.");
            }
        }
    }

    private UpDocument chooseOffer() {
        if (rideOffer == null) return routeOffer;
        if (routeOffer == null) return rideOffer;
        long a = DriverRepository.offerExpiryMillis(rideOffer);
        long b = DriverRepository.offerExpiryMillis(routeOffer);
        if (a <= 0 && b <= 0) return rideOffer;
        if (a <= 0) return routeOffer;
        if (b <= 0) return rideOffer;
        return a <= b ? rideOffer : routeOffer;
    }

    private void showReconnect() {
        ServiceCompat.startForeground(this, NotificationHelper.ONLINE_ID,
                NotificationHelper.onlineNotification(this,
                        "ONLINE • conexão será restabelecida automaticamente"),
                foregroundType());
    }

    private void publishTelemetry() {
        if (driverId.isEmpty()) return;
        DeviceStatus.Battery b = DeviceStatus.battery(this);
        if (b.level < 0) return;

        boolean meaningfulChange = !telemetrySent
                || b.charging != lastCharging
                || Math.abs(b.level - lastBatteryLevel) >= 5;
        if (!meaningfulChange) return;

        repo.saveDeviceTelemetry(driverId, b.level, b.charging)
                .addOnSuccessListener(unused -> {
                    telemetrySent = true;
                    lastBatteryLevel = b.level;
                    lastCharging = b.charging;
                });
    }

    @Override public void onDestroy() {
        if (rideListener != null) rideListener.remove();
        if (routeListener != null) routeListener.remove();
        handler.removeCallbacks(telemetry);
        if (gps != null && gpsCallback != null) gps.removeLocationUpdates(gpsCallback);
        gpsCallback = null;
        OfferAlertPlayer.stop();
        super.onDestroy();
    }

    @Nullable @Override public IBinder onBind(Intent intent) { return null; }
}
