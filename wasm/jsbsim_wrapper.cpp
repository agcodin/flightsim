// Thin embind wrapper around JSBSim's FGFDMExec for the browser.
#include <emscripten/bind.h>
#include <memory>
#include <string>
#include "FGFDMExec.h"
#include "initialization/FGInitialCondition.h"
#include "input_output/FGPropertyManager.h"

using namespace emscripten;

class Sim {
 public:
  Sim() : fdm(new JSBSim::FGFDMExec()) {
    fdm->SetRootDir(SGPath("/jsb"));
    fdm->SetAircraftPath(SGPath("aircraft"));
    fdm->SetEnginePath(SGPath("engine"));
    fdm->SetSystemsPath(SGPath("systems"));
    fdm->SetDebugLevel(0);
  }
  bool load(const std::string& model) { return fdm->LoadModel(model); }
  // Missing properties return NaN instead of throwing, so typos show up in the HUD.
  double get(const std::string& name) {
    auto node = fdm->GetPropertyManager()->GetNode(name);
    return node ? node->getDoubleValue() : NAN;
  }
  bool set(const std::string& name, double v) {
    auto node = fdm->GetPropertyManager()->GetNode(name, true);
    if (!node) return false;
    node->setDoubleValue(v);
    return true;
  }
  bool runIC() { return fdm->RunIC(); }
  void setDt(double dt) { fdm->Setdt(dt); }
  double getDt() { return fdm->GetDeltaT(); }
  // Advances n fixed steps; returns false if the sim asked to terminate.
  bool step(int n) {
    for (int i = 0; i < n; i++)
      if (!fdm->Run()) return false;
    return true;
  }
  bool trim(int mode) {
    try { fdm->DoTrim(mode); return true; } catch (...) { return false; }
  }

 private:
  std::unique_ptr<JSBSim::FGFDMExec> fdm;
};

EMSCRIPTEN_BINDINGS(jsbsim) {
  class_<Sim>("Sim")
      .constructor<>()
      .function("load", &Sim::load)
      .function("get", &Sim::get)
      .function("set", &Sim::set)
      .function("runIC", &Sim::runIC)
      .function("setDt", &Sim::setDt)
      .function("getDt", &Sim::getDt)
      .function("step", &Sim::step)
      .function("trim", &Sim::trim);
}
