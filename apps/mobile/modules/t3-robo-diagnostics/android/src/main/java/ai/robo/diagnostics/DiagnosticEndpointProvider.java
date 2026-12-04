// SPDX-License-Identifier: MIT
package ai.robo.diagnostics;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;

/** Only the locally installed, pinned broker can inspect or flush SDK state. No app data read. */
public final class DiagnosticEndpointProvider extends ContentProvider {
    public boolean onCreate(){return true;}
    public Bundle call(String method,String argument,Bundle extras){
        if(getContext()==null)throw new IllegalStateException("Diagnostics context unavailable");
        try{
            new BrokerClient(getContext()).enforceBrokerCaller();
            if(!"snapshot".equals(method)&&!"flush".equals(method)&&!"check".equals(method))throw new SecurityException("Unknown diagnostics check");
            RoboDiagnostics diagnostics=RoboDiagnostics.get(getContext());if("flush".equals(method)){diagnostics.event("state",new org.json.JSONObject().put("operation","snapshot"));diagnostics.flush();}
            if("check".equals(method)&&!"snapshot".equals(argument)&&!"refresh".equals(argument))throw new SecurityException("Unknown app diagnostics check");
            Bundle result=new Bundle();result.putString("snapshot",("check".equals(method)?diagnostics.check(argument):diagnostics.snapshot()).toString());return result;
        }catch(SecurityException forbidden){throw forbidden;}catch(Exception unavailable){throw new IllegalStateException("Diagnostics check unavailable");}
    }
    public Cursor query(Uri u,String[] p,String s,String[] a,String o){throw new SecurityException("Use authenticated diagnostic checks");}
    public String getType(Uri u){return null;}
    public Uri insert(Uri u,ContentValues v){throw new UnsupportedOperationException();}
    public int delete(Uri u,String s,String[] a){throw new UnsupportedOperationException();}
    public int update(Uri u,ContentValues v,String s,String[] a){throw new UnsupportedOperationException();}
}
