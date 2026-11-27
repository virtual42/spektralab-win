#include "../host/sheet.hpp"
#include <iostream>
#include <stdexcept>
void check(bool value,const char* message){if(!value)throw std::runtime_error(message);}
int main(){try{
    spkhost::Sheet sheet(25.4,25.4,100,{65535,65535,65535});
    check(sheet.width==100&&sheet.height==100,"physical sheet scale");
    uint16_t red[4*2*4];for(size_t i=0;i<32;i+=4){red[i]=65535;red[i+1]=red[i+2]=0;red[i+3]=65535;}
    sheet.place(red,4,2,12.7,12.7,12.7,12.7,90);
    auto green=[&](int x,int y){return sheet.rgb[(y*100+x)*3+1];};
    check(green(50,28)==0&&green(28,50)==65535&&green(0,0)==65535,"rotation/contain/outside paper");
    uint16_t blue[]={0,0,65535,65535};sheet.place(blue,1,1,12.7,12.7,2.54,2.54,0);
    check(sheet.rgb[(50*100+50)*3]==0&&sheet.rgb[(50*100+50)*3+2]==65535,"stack order");
    const uint16_t ramp[]={0,0,0,65535,65535,65535,65535,65535};
    spkhost::Sheet linear(25.4,25.4,101,{0,0,0});linear.place(ramp,2,1,12.7,12.7,25.4,25.4,0);
    check(std::abs(int(linear.rgb[(50*101+50)*3])-48192)<3,"sheet resampling must interpolate linear light");
    bool refused=false;try{spkhost::Sheet giant(5000,5000,1200,{0,0,0});}catch(...){refused=true;}check(refused,"oversized sheet accepted");
    std::cout<<"Physical sheet scale, rotation, stacking, linear-light interpolation and limits passed\n";return 0;
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}}
