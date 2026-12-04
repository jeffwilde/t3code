// SPDX-License-Identifier: MIT
package ai.robo.diagnostics;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
public final class DiagnosticsUnlockedReceiver extends BroadcastReceiver {
    public void onReceive(Context c,Intent i){if(Intent.ACTION_USER_UNLOCKED.equals(i.getAction()))RoboDiagnostics.get(c).flush();}
}
