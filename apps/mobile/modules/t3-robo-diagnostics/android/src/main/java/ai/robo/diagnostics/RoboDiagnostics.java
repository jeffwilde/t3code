// SPDX-License-Identifier: MIT
package ai.robo.diagnostics;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.Application;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.util.UUID;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** Tiny shared producer. Collection/IPC stay off input, render and application UI threads. */
public final class RoboDiagnostics {
    private static volatile RoboDiagnostics instance;
    private final ScheduledThreadPoolExecutor worker=new ScheduledThreadPoolExecutor(1,r->{Thread t=new Thread(r,"robo-diagnostics");t.setDaemon(true);return t;});
    private final AtomicBoolean scheduled=new AtomicBoolean();
    private final AtomicLong admissionDrops=new AtomicLong();
    public interface Check { JSONObject run()throws Exception; }
    private final java.util.concurrent.ConcurrentHashMap<String,Check> checks=new java.util.concurrent.ConcurrentHashMap<>();
    private volatile String processId=UUID.randomUUID().toString();
    private final Context context;
    private volatile EventJournal journal;
    private BrokerClient broker;
    private long buildCode;
    private String sourceCommit;
    private int failures;
    private volatile int lastStatus;
    private RoboDiagnostics(Context c){context=c.getApplicationContext();worker.setRemoveOnCancelPolicy(true);}
    public static RoboDiagnostics get(Context c){
        if(instance==null)synchronized(RoboDiagnostics.class){if(instance==null){instance=new RoboDiagnostics(c);instance.start();}}
        return instance;
    }
    public int lastDeliveryStatus(){return lastStatus;}
    /** Opens the pinned broker's local support UI. This never starts or escalates support. */
    public static boolean openSupport(Context from){
        try{return new BrokerClient(from).openSupport(from);}catch(Exception unavailable){return false;}
    }
    /** App-owned fast snapshot or enqueue-refresh; never perform blocking IO/UI in this callback. */
    public void registerCheck(String name,Check handler){
        if(!"snapshot".equals(name)&&!"refresh".equals(name))throw new IllegalArgumentException("Unregistered diagnostics check");
        checks.put(name,java.util.Objects.requireNonNull(handler));
    }
    JSONObject check(String name)throws Exception{
        Check handler=checks.get(name);JSONObject result=snapshot().put("appCheckAvailable",handler!=null);
        if(handler!=null)result.put("appState",DiagnosticSchema.data(new JSONObject(handler.run().toString())));
        return result;
    }
    public JSONObject snapshot()throws Exception{
        JSONObject result=new JSONObject().put("schemaVersion",1).put("sdkVersion",DiagnosticSchema.VERSION).put("packageId",context.getPackageName())
            .put("versionCode",buildCode>0?buildCode:JSONObject.NULL).put("sourceCommit",sourceCommit==null?JSONObject.NULL:sourceCommit).put("lastDeliveryStatus",lastStatus);
        EventJournal saved=journal;if(saved==null)return result.put("ready",false);
        JSONObject s=saved.snapshot();return result.put("ready",true).put("instanceId",s.getString("instanceId"))
            .put("queuedEvents",s.getJSONArray("events").length()).put("pendingBatch",!s.isNull("pending")).put("droppedEvents",s.getLong("droppedEvents")+admissionDrops.get());
    }
    @SuppressWarnings("deprecation")
    private void start(){
        worker.execute(()->{try{
            Context storage=Build.VERSION.SDK_INT>=24?context.createDeviceProtectedStorageContext():context;
            String process=Build.VERSION.SDK_INT>=28?Application.getProcessName():context.getApplicationInfo().processName;
            android.content.pm.PackageInfo info=context.getPackageManager().getPackageInfo(context.getPackageName(),0);
            long code=Build.VERSION.SDK_INT>=28?info.getLongVersionCode():info.versionCode;
            Bundle meta=context.getPackageManager().getApplicationInfo(context.getPackageName(),android.content.pm.PackageManager.GET_META_DATA).metaData;
            String commit=meta==null?null:meta.getString("ai.robo.diagnostics.sourceCommit");
            if(commit!=null&&!commit.matches("[a-f0-9]{40}"))commit=null;
            buildCode=code;sourceCommit=commit;
            byte[] digest=java.security.MessageDigest.getInstance("SHA-256").digest(process.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder processKey=new StringBuilder();for(int i=0;i<12;i++)processKey.append(String.format(java.util.Locale.ROOT,"%02x",digest[i]&255));
            journal=new EventJournal(new File(storage.getNoBackupFilesDir(),"diagnostics-"+processKey+".v1.json"),context.getPackageName(),code,commit);
            broker=new BrokerClient(context);append("process.start",new JSONObject().put("sdkInt",Build.VERSION.SDK_INT));
        }catch(Exception unavailable){lastStatus=507;}});
        if(context instanceof Application){
            Application app=(Application)context;
            app.registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks(){
                public void onActivityResumed(Activity a){event("activity.resume",new JSONObject());flush();}
                public void onActivityPaused(Activity a){event("activity.pause",new JSONObject());}
                public void onActivityCreated(Activity a,Bundle b){}public void onActivityStarted(Activity a){}
                public void onActivityStopped(Activity a){}public void onActivitySaveInstanceState(Activity a,Bundle b){}public void onActivityDestroyed(Activity a){}
            });
            app.registerComponentCallbacks(new ComponentCallbacks2(){
                public void onTrimMemory(int level){try{event("memory.trim",new JSONObject().put("count",Math.max(0,level)));}catch(Exception ignored){}}
                public void onLowMemory(){onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE);}public void onConfigurationChanged(Configuration c){}
            });
        }
        Thread.UncaughtExceptionHandler previous=Thread.getDefaultUncaughtExceptionHandler();
        if(previous!=null)Thread.setDefaultUncaughtExceptionHandler((thread,error)->{
            // The original handler always runs. No network, exception messages or thread names.
            try{recordCrash(error);}catch(Throwable ignored){}finally{previous.uncaughtException(thread,error);}
        });
    }
    public void event(String kind,JSONObject data){
        event(kind,data,null);
    }
    /** Shared operation UUID connects phone, watch and app-specific events. */
    public void event(String kind,JSONObject data,String operationId){
        if(worker.getQueue().size()>=64){admissionDrops.incrementAndGet();lastStatus=429;return;}
        final JSONObject copy;
        try{copy=new JSONObject(data.toString());DiagnosticSchema.data(copy);if(operationId!=null)DiagnosticSchema.uuid(operationId);}catch(Exception invalid){lastStatus=400;return;}
        worker.execute(()->{try{if(journal!=null){journal.append(eventObject(kind,copy,operationId));flush();}}catch(Exception unavailable){lastStatus=507;}});
    }
    private JSONObject eventObject(String kind,JSONObject data,String operationId)throws Exception{
        return DiagnosticSchema.event(new JSONObject().put("id",UUID.randomUUID().toString()).put("atUnixMs",System.currentTimeMillis())
            .put("elapsedMs",SystemClock.elapsedRealtime()).put("processId",processId).put("operationId",operationId==null?JSONObject.NULL:operationId).put("versionCode",buildCode)
            .put("sourceCommit",sourceCommit==null?JSONObject.NULL:sourceCommit).put("kind",kind).put("data",data));
    }
    private void append(String kind,JSONObject data)throws Exception{
        if(journal==null)return;journal.append(eventObject(kind,data,null));flush();
    }
    private void recordCrash(Throwable error)throws Exception{
        EventJournal saved=journal;if(saved==null)return;
        saved.append(eventObject("failure",DiagnosticSchema.failure(error),null));
    }
    public void flush(){
        if(!scheduled.compareAndSet(false,true))return;
        worker.schedule(()->{
            scheduled.set(false);
            try{
                if(journal==null||broker==null)return;
                long dropped=admissionDrops.getAndSet(0);
                if(dropped>0)try{journal.addDroppedEvents(dropped);}catch(Exception failed){admissionDrops.addAndGet(dropped);throw failed;}
                String scope=broker.scope();
                if(journal.bindScope(scope)){processId=UUID.randomUUID().toString();journal.append(eventObject("state",new JSONObject().put("operation","snapshot"),null));}
                JSONObject report=journal.pending(System.currentTimeMillis());if(report==null)return;
                JSONObject ack=broker.offer(report,scope);
                if(ack!=null&&ack.optBoolean("scopeChanged")){journal.bindScope(ack.getString("scopeEpoch"));processId=UUID.randomUUID().toString();journal.append(eventObject("state",new JSONObject().put("operation","snapshot"),null));flush();return;}
                if(ack==null||!journal.acknowledge(ack)){lastStatus=503;scheduleRetry();return;}
                lastStatus=200;failures=0;
                if(journal.snapshot().getJSONArray("events").length()>0)flush();
            }catch(SecurityException forbidden){lastStatus=403;}
            catch(Exception unavailable){lastStatus=503;scheduleRetry();}
        },1000,TimeUnit.MILLISECONDS);
    }
    private void scheduleRetry(){
        if(++failures>8)return;long delay=Math.min(300000,5000L<<Math.min(6,failures-1));
        if(scheduled.compareAndSet(false,true))worker.schedule(()->{scheduled.set(false);flush();},delay,TimeUnit.MILLISECONDS);
    }
}
