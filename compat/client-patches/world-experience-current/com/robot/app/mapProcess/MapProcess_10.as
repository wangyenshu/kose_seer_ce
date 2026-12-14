package com.robot.app.mapProcess
{
   import com.robot.app.energy.utils.*;
   import com.robot.app.spacesurvey.*;
   import com.robot.app.task.control.*;
   import com.robot.app.task.taskscollection.Task532;
   import com.robot.core.manager.*;
   import com.robot.core.manager.map.*;
   import com.robot.core.manager.map.config.BaseMapProcess;
   import com.robot.core.mode.BossModel;
   import com.robot.core.mode.OgreModel;
   import com.robot.core.npc.*;
   import flash.display.MovieClip;
   import flash.display.Sprite;
   import flash.events.*;
   
   public class MapProcess_10 extends BaseMapProcess
   {
      
      private var pipi_npc:OgreModel;
      
      private var _pipi_mc:MovieClip;
      
      private var _pipi_pic:MovieClip;
      
      private var _bossMC:BossModel;
      
      private var wetlandButton:Sprite;
      
      public function MapProcess_10()
      {
         super();
      }
      
      override protected function init() : void
      {
         // 任务532（赫尔卡星宝藏·复苏的活力之匙）的蘑菇也分布在本图；与地图11、12一样在任务状态就绪后初始化。
         var map:BaseMapProcess = this;
         TasksController.runAfterTrackedTaskStatus(function():void
         {
            Task532.initMap(map);
         },this);
         SpaceSurveyTool.getInstance().show("克洛斯星");
         this._pipi_mc = topLevel["pipi_mc"];
         this._pipi_mc.gotoAndStop(1);
         this._pipi_mc.visible = false;
         if(TasksManager.getTaskStatus(TaskController_90.TASK_ID) == TasksManager.COMPLETE)
         {
            if(Boolean(NpcController.curNpc))
            {
               this.addEventNpc();
            }
            return;
         }
         this._pipi_pic = MapLibManager.getMovieClip("Pipipic");
         topLevel.addChild(this._pipi_pic);
         this._pipi_pic.x = 2000;
         this._pipi_pic.y = 97;
         TasksManager.getProStatusList(TaskController_90.TASK_ID,function(param1:Array):void
         {
            TaskController_90.initFun(delAdd,_pipi_mc,_pipi_pic);
            if(Boolean(param1[0]))
            {
               addEventNpc();
            }
         });
      }
      
      private function addEventNpc() : void
      {
         this._pipi_mc.addEventListener(Event.ENTER_FRAME,this.enterFrameHandler);
      }
      
      private function enterFrameHandler(param1:Event) : void
      {
         if(Boolean(NpcController.curNpc))
         {
            this._pipi_mc.removeEventListener(Event.ENTER_FRAME,this.enterFrameHandler);
            NpcController.curNpc.npc.npc.visible = false;
         }
      }
      
      private function clickPIPIHandler(param1:MouseEvent) : void
      {
         TaskController_90.clickPIPI();
      }
      
      public function exploitOre() : void
      {
         EnergyController.exploit();
      }
      
      private function clickHandler(param1:MouseEvent) : void
      {
      }
      
      private function delAdd() : void
      {
      }
      
      override public function destroy() : void
      {
         Task532.destroy(this);
         if(this._pipi_mc)
         {
            this._pipi_mc.removeEventListener(Event.ENTER_FRAME,this.enterFrameHandler);
         }
      }
   }
}

