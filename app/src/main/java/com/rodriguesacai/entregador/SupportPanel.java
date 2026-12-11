package com.rodriguesacai.entregador;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.os.Build;
import android.os.PowerManager;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.core.content.ContextCompat;
import androidx.core.app.NotificationManagerCompat;
import org.json.JSONObject;

final class SupportPanel {
    private SupportPanel() {}
    private static void line(Context c, LinearLayout card, String title, boolean good, String detail) {
        LinearLayout row=Ui.row(c), labels=new LinearLayout(c);
        labels.setOrientation(LinearLayout.VERTICAL);
        labels.addView(Ui.text(c,title,15,true));
        labels.addView(Ui.muted(c,detail,12));
        row.addView(labels,new LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1f));
        row.addView(Ui.pill(c,good?"OK":"ATENÇÃO",good?R.color.up_success:R.color.up_warning));
        card.addView(row);
        card.addView(Ui.divider(c));
    }
    static void show(Context c, LinearLayout root, boolean online, boolean profile, boolean internet, Runnable refresh) {
        boolean location=ContextCompat.checkSelfPermission(c,Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED;
        LocationManager lm=(LocationManager)c.getSystemService(Context.LOCATION_SERVICE);
        boolean gps=lm!=null && lm.isProviderEnabled(LocationManager.GPS_PROVIDER);
        boolean notifications=NotificationManagerCompat.from(c).areNotificationsEnabled();
        PowerManager pm=(PowerManager)c.getSystemService(Context.POWER_SERVICE);
        boolean batteryOk=pm!=null && pm.isIgnoringBatteryOptimizations(c.getPackageName());
        DeviceStatus.Battery battery=DeviceStatus.battery(c);
        LinearLayout card=Ui.card(c);
        card.addView(Ui.text(c,"Confira seu aparelho",19,true));
        line(c,card,"Internet",internet,internet?"Rede disponível":"Conecte-se a uma rede");
        line(c,card,"Localização",location&&gps,location&&gps?"Liberada e ativa":"Ative o GPS e libere a localização");
        line(c,card,"Notificações",notifications,notifications?"Avisos permitidos":"Libere os avisos");
        line(c,card,"Segundo plano",batteryOk,batteryOk?"Sem restrição de bateria detectada":"A economia de bateria pode limitar os avisos");
        line(c,card,"Cadastro",profile,profile?"Cadastro localizado":"Cadastro não confirmado");
        card.addView(Ui.muted(c,"Disponibilidade: "+(online?"Online":"Offline")+". A comunicação com a central será verificada ao gerar o código.",12));
        Button settings=Ui.secondaryButton(c,"Ajustar permissões");
        settings.setOnClickListener(v->c.startActivity(new Intent(c,PermissionCenterActivity.class)));
        card.addView(settings);
        Button again=Ui.secondaryButton(c,"Verificar novamente");
        again.setOnClickListener(v->refresh.run()); card.addView(again); root.addView(card);
        LinearLayout help=Ui.card(c);
        help.addView(Ui.text(c,"Precisa de ajuda?",19,true));
        help.addView(Ui.muted(c,"Gere um código para o suporte. O relatório não contém senhas, localização exata ou dados de pagamento.",13));
        TextView result=Ui.text(c,"",17,true);help.addView(result);
        Button copy=Ui.secondaryButton(c,"Copiar código");copy.setVisibility(View.GONE);help.addView(copy);
        Button generate=Ui.button(c,"Gerar código de suporte");
        generate.setOnClickListener(v->{
            if(!internet){result.setText("Sem internet. Conecte-se e verifique novamente.");return;}
            JSONObject body=new JSONObject();
            try {
                body.put("app_version",BuildConfig.VERSION_NAME);body.put("android_sdk",Build.VERSION.SDK_INT);
                body.put("internet",internet);body.put("online",online);
                body.put("location_permission",location);body.put("gps_enabled",gps);
                body.put("notifications_enabled",notifications);body.put("battery_unrestricted",batteryOk);
                body.put("battery_level",battery.level);body.put("charging",battery.charging);
            }catch(org.json.JSONException e){result.setText("Não foi possível preparar o diagnóstico.");return;}
            generate.setEnabled(false);copy.setVisibility(View.GONE);result.setText("Verificando comunicação com a UP…");
            new SupabaseDriverApi().supportReport(body).addOnSuccessListener(j->{
                generate.setEnabled(true);
                String code=j.optString("code");
                if(!code.matches("UP-[0-9A-F]{16}")){result.setText("Não foi possível gerar o código.");return;}
                result.setText(code+"\nVálido por até 72 horas.");
                copy.setVisibility(View.VISIBLE);copy.setOnClickListener(x->{
                    ClipboardManager cb=(ClipboardManager)c.getSystemService(Context.CLIPBOARD_SERVICE);
                    if(cb!=null){cb.setPrimaryClip(ClipData.newPlainText("Código UP",code));Toast.makeText(c,"Código copiado.",Toast.LENGTH_SHORT).show();}
                });
            }).addOnFailureListener(e->{generate.setEnabled(true);result.setText("Não foi possível gerar o código. Confira sua conexão e tente novamente.");});
        });
        help.addView(generate);root.addView(help);
    }
}
