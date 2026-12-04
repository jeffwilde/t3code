// SPDX-License-Identifier: MIT
package ai.robo.diagnostics;

import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Exact pending batch is durable before handoff; new events cannot change retry identity. */
public final class EventJournal {
    private final AtomicFile file;
    private final String packageId,sourceCommit;
    private final long versionCode;
    private JSONObject state;
    public EventJournal(File path,String packageId,long versionCode,String sourceCommit)throws Exception{
        this.file=new AtomicFile(path);this.packageId=packageId;this.versionCode=versionCode;this.sourceCommit=sourceCommit;
        if(path.exists()||new File(path+".bak").exists()||new File(path+".new").exists()){
            if(path.length()>131072)throw new IllegalStateException("Diagnostic journal is oversized");
            state=new JSONObject(new String(file.readFully(),StandardCharsets.UTF_8));
            DiagnosticSchema.uuid(state.getString("instanceId"));
            if(state.getJSONArray("events").length()>DiagnosticSchema.MAX_QUEUED_EVENTS)throw new IllegalStateException("Diagnostic journal is oversized");
            if(!state.isNull("pending"))DiagnosticSchema.report(state.getJSONObject("pending"));
        }else{
            state=new JSONObject().put("instanceId",UUID.randomUUID().toString()).put("sequence",0L)
                .put("droppedEvents",0L).put("events",new JSONArray()).put("pending",JSONObject.NULL);
            save(state);
        }
    }
    private void save(JSONObject next)throws Exception{
        byte[] bytes=next.toString().getBytes(StandardCharsets.UTF_8);if(bytes.length>131072)throw new IllegalStateException("Diagnostic journal is oversized");
        FileOutputStream out=file.startWrite();try{out.write(bytes);file.finishWrite(out);}catch(Throwable error){file.failWrite(out);throw error;}
        // Android AtomicFile logs some rename failures instead of throwing.
        // Never advance a batch identity until the committed bytes read back.
        if(!java.util.Arrays.equals(file.readFully(),bytes))throw new java.io.IOException("Diagnostic commit was not durable");
        state=next;
    }
    public synchronized void append(JSONObject event)throws Exception{
        DiagnosticSchema.event(event);JSONObject next=new JSONObject(state.toString());JSONArray es=next.getJSONArray("events");
        if(es.length()==DiagnosticSchema.MAX_QUEUED_EVENTS){es.remove(0);next.put("droppedEvents",next.getLong("droppedEvents")+1);}
        es.put(new JSONObject(event.toString()));save(next);
    }
    public synchronized JSONObject pending(long now)throws Exception{
        if(!state.isNull("pending"))return new JSONObject(state.getJSONObject("pending").toString());
        JSONObject next=new JSONObject(state.toString());JSONArray es=next.getJSONArray("events");if(es.length()==0)return null;
        long seq=state.getLong("sequence")+1;if(seq>DiagnosticSchema.MAX_SEQUENCE)throw new IllegalStateException("Diagnostic sequence exhausted");
        JSONArray batch=new JSONArray();int n=Math.min(DiagnosticSchema.MAX_EVENTS,es.length());
        for(int i=0;i<n;i++)batch.put(es.getJSONObject(i));
        JSONObject report=new JSONObject().put("schemaVersion",1).put("sdkVersion",DiagnosticSchema.VERSION)
            .put("packageId",packageId).put("versionCode",versionCode).put("sourceCommit",sourceCommit==null?JSONObject.NULL:sourceCommit)
            .put("instanceId",state.getString("instanceId")).put("reportId",UUID.randomUUID().toString())
            .put("sequence",seq).put("capturedAtUnixMs",now).put("droppedEvents",state.getLong("droppedEvents")).put("events",batch);
        // Large stacks are split into smaller batches without truncating accepted events.
        while(report.toString().getBytes(StandardCharsets.UTF_8).length>DiagnosticSchema.MAX_BYTES&&batch.length()>1)batch.remove(batch.length()-1);
        DiagnosticSchema.report(report);
        for(int i=0;i<batch.length();i++)es.remove(0);
        next.put("sequence",seq).put("pending",report);save(next);return new JSONObject(report.toString());
    }
    public synchronized boolean acknowledge(JSONObject ack)throws Exception{
        if(state.isNull("pending"))return false;JSONObject p=state.getJSONObject("pending");
        if(!ack.optBoolean("accepted")||!ack.optString("packageId").equals(packageId)||!ack.optString("instanceId").equals(p.getString("instanceId"))||
            !ack.optString("reportId").equals(p.getString("reportId"))||ack.optLong("sequence")!=p.getLong("sequence"))return false;
        JSONObject next=new JSONObject(state.toString()).put("pending",JSONObject.NULL);save(next);return true;
    }
    public synchronized JSONObject snapshot()throws JSONException{return new JSONObject(state.toString());}
    /** A private broker epoch fences queued events across account/credential boundaries. */
    public synchronized boolean bindScope(String epoch)throws Exception{
        DiagnosticSchema.uuid(epoch);String old=state.optString("scopeEpoch","");if(epoch.equals(old))return false;
        JSONObject next=new JSONObject(state.toString()).put("scopeEpoch",epoch);boolean changed=!old.isEmpty();
        if(changed){long dropped=next.getJSONArray("events").length()+(next.isNull("pending")?0:next.getJSONObject("pending").getJSONArray("events").length());
            next.put("instanceId",UUID.randomUUID().toString()).put("sequence",0L).put("events",new JSONArray()).put("pending",JSONObject.NULL).put("droppedEvents",next.getLong("droppedEvents")+dropped);}
        save(next);return changed;
    }
    public synchronized void addDroppedEvents(long count)throws Exception{
        if(count<=0)return;JSONObject next=new JSONObject(state.toString()).put("droppedEvents",Math.addExact(state.getLong("droppedEvents"),count));save(next);
    }
}
