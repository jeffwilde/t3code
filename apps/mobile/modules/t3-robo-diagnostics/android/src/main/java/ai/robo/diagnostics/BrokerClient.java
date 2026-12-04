// SPDX-License-Identifier: MIT
package ai.robo.diagnostics;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import org.json.JSONObject;
import java.security.MessageDigest;

/** App credentials never cross IPC. Both ends verify the actual Android signing identity. */
final class BrokerClient {
    static final String PACKAGE="ai.robo.apps";
    static final String SIGNER="c12547816534b3e14b18d18cd2c3bdbf9e62916873dfeb864fb2f31e26aa2008";
    private final Context context;
    private final String brokerPackage,brokerSigner;
    BrokerClient(Context c)throws Exception{
        context=c.getApplicationContext();
        Bundle meta=context.getPackageManager().getApplicationInfo(context.getPackageName(),PackageManager.GET_META_DATA).metaData;
        brokerPackage=meta==null?PACKAGE:meta.getString("ai.robo.diagnostics.brokerPackage",PACKAGE);
        brokerSigner=meta==null?SIGNER:meta.getString("ai.robo.diagnostics.brokerSignerSha256",SIGNER);
        if(!brokerSigner.matches("[a-f0-9]{64}"))throw new SecurityException("Invalid diagnostics broker pin");
    }
    @SuppressWarnings("deprecation")
    static boolean signedBy(Context c,String pkg,String pin,int uid)throws Exception{
        PackageInfo info=c.getPackageManager().getPackageInfo(pkg,Build.VERSION.SDK_INT>=28?PackageManager.GET_SIGNING_CERTIFICATES:PackageManager.GET_SIGNATURES);
        if(uid>=0&&(info.applicationInfo==null||info.applicationInfo.uid!=uid))return false;
        android.content.pm.Signature[] signatures=Build.VERSION.SDK_INT>=28?(info.signingInfo==null?null:info.signingInfo.getApkContentsSigners()):info.signatures;
        if(signatures==null||signatures.length!=1)return false;
        byte[] digest=MessageDigest.getInstance("SHA-256").digest(signatures[0].toByteArray());StringBuilder hex=new StringBuilder();
        for(byte b:digest)hex.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
        return hex.toString().equals(pin);
    }
    private String authority()throws Exception{
        String authority=brokerPackage+".diagnostics.broker";
        android.content.pm.ProviderInfo provider=context.getPackageManager().resolveContentProvider(authority,0);
        // A valid Apps package alone does not establish who owns this authority,
        // particularly while an older Apps build lacks the new provider.
        if(provider==null||!brokerPackage.equals(provider.packageName)||provider.applicationInfo==null||
            !signedBy(context,brokerPackage,brokerSigner,provider.applicationInfo.uid))throw new SecurityException("Diagnostics broker authority or signer mismatch");
        return authority;
    }
    String scope()throws Exception{
        Bundle reply=context.getContentResolver().call(Uri.parse("content://"+authority()),"scope",context.getPackageName(),null);
        if(reply==null)throw new IllegalStateException("Diagnostics broker scope unavailable");return DiagnosticSchema.uuid(reply.getString("scopeEpoch",""));
    }
    boolean openSupport(Context from)throws Exception{
        authority();
        android.content.Intent intent=new android.content.Intent("ai.robo.apps.action.SUPPORT").setPackage(brokerPackage);
        android.content.pm.ResolveInfo resolved=context.getPackageManager().resolveActivity(intent,0);
        if(resolved==null||resolved.activityInfo==null||!brokerPackage.equals(resolved.activityInfo.packageName)||
            !signedBy(context,brokerPackage,brokerSigner,resolved.activityInfo.applicationInfo.uid))return false;
        intent.setComponent(new android.content.ComponentName(brokerPackage,resolved.activityInfo.name));
        if(!(from instanceof android.app.Activity))intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
        from.startActivity(intent);return true;
    }
    JSONObject offer(JSONObject report,String scopeEpoch)throws Exception{
        String authority=authority();Bundle request=new Bundle();request.putString("report",report.toString());request.putString("scopeEpoch",scopeEpoch);
        Bundle ack=context.getContentResolver().call(Uri.parse("content://"+authority),"append",context.getPackageName(),request);
        return ack==null?null:new JSONObject(ack.getString("ack","{}"));
    }
    void enforceBrokerCaller()throws Exception{
        int uid=android.os.Binder.getCallingUid();String[] names=context.getPackageManager().getPackagesForUid(uid);
        if(names==null||!new java.util.HashSet<>(java.util.Arrays.asList(names)).equals(java.util.Collections.singleton(brokerPackage))||!signedBy(context,brokerPackage,brokerSigner,uid))
            throw new SecurityException("Diagnostic inspection caller is not the pinned broker");
    }
}
